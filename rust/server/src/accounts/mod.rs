//! Who can enter in a server, and what each one can do there. On a computer of one person none of
//! this exists.

use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::http::{HeaderMap, HeaderValue, Method, header};
use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use rand::RngExt;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use url::Url;
use uuid::Uuid;
use webauthn_rs::prelude::{DiscoverableAuthentication, DiscoverableKey, Passkey, PasskeyRegistration, PublicKeyCredential, RegisterPublicKeyCredential};
use webauthn_rs::{Webauthn, WebauthnBuilder};

use crate::local::{Answer, Problem, Request, not_found, read_json, refused, send_json};

pub mod mail;
pub mod store;

use mail::MailServer;
use store::{Account, Role, Store};

const MINUTE: i64 = 60;
const CODE_LASTS: i64 = 10 * MINUTE;
const SETUP_LASTS: i64 = 60 * MINUTE;
const SESSION_LASTS: i64 = 30 * 24 * 60 * MINUTE;
const CEREMONY_LASTS: i64 = 5 * MINUTE;
const MAX_ATTEMPTS: i64 = 5;
/// Anyone can start one, so they do not fill the memory.
const MAX_CEREMONIES: usize = 256;
const MAIL: &str = "mail";
const TOKEN: &str = "onesight_";

/// A person, and what they can do.
pub struct Who {
    pub email: String,
    pub is_admin: bool,
    roles: HashMap<String, Role>,
}

impl Who {
    /// What is in no project can read everything, so it is only for administrators.
    pub fn role(&self, project: &str) -> Option<Role> {
        if self.is_admin { Some(Role::Owner) } else { self.roles.get(project).copied().filter(|_| !project.is_empty()) }
    }
}

enum Ceremony {
    Enter(DiscoverableAuthentication),
    Register { email: String, state: PasskeyRegistration },
}

/// The first administrator, until the code that was sent to them arrives.
struct Pending {
    email: String,
    mail: MailServer,
    hash: String,
    attempts: i64,
    expires: i64,
}

struct Setup {
    /// The hash of the code that the program printed.
    token: String,
    expires: i64,
    pending: Option<Pending>,
}

pub struct Accounts {
    pub store: Store,
    /// Without the `/` at the end.
    address: String,
    is_https: bool,
    webauthn: Webauthn,
    ceremonies: Mutex<HashMap<String, (i64, Ceremony)>>,
    setup: Mutex<Option<Setup>>,
    limits: Limits,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs().try_into().unwrap_or(i64::MAX)
}

/// It cannot be guessed.
fn secret() -> String {
    let mut bytes = [0_u8; 32];
    rand::rng().fill(&mut bytes[..]);
    BASE64_URL_SAFE_NO_PAD.encode(bytes)
}

fn hash(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

/// Six digits. Its hash is with a salt, because there are few.
fn new_code(email: &str) -> (String, String) {
    let code = format!("{:06}", rand::rng().random_range(0..1_000_000_u32));
    let salt = secret();
    let hash = hash_of_code(&salt, email, &code);
    (code, format!("{salt}:{hash}"))
}

fn hash_of_code(salt: &str, email: &str, code: &str) -> String {
    hash(&format!("{salt}:{email}:{code}"))
}

fn is_code(saved: &str, email: &str, code: &str) -> bool {
    saved.split_once(':').is_some_and(|(salt, hash)| is_same(hash, &hash_of_code(salt, email, code.trim())))
}

fn is_same(a: &str, b: &str) -> bool {
    a.as_bytes().ct_eq(b.as_bytes()).into()
}

fn email_of(typed: &str) -> Result<String, Problem> {
    let email = typed.trim().to_lowercase();
    let is_right = email.len() <= 200
        && !email.contains(|c: char| c.is_whitespace() || c.is_control() || matches!(c, '<' | '>' | ',' | '"'))
        && email.split_once('@').is_some_and(|(name, domain)| !name.is_empty() && !domain.is_empty() && !domain.contains('@'));
    if is_right { Ok(email) } else { Err(refused(400, "That is not an email address.")) }
}

fn name_of(typed: &str) -> Result<String, Problem> {
    let name = typed.trim();
    if name.is_empty() || name.chars().count() > 80 { Err(refused(400, "It needs a name, of 80 characters at most.")) } else { Ok(name.into()) }
}

/// How many times something can be done in ten minutes.
#[derive(Default)]
struct Limits(Mutex<HashMap<String, Vec<Instant>>>);

impl Limits {
    fn check(&self, what: &str, most: usize) -> Result<(), Problem> {
        const WINDOW: Duration = Duration::from_mins(10);
        let mut done = lock(&self.0);
        let now = Instant::now();
        done.retain(|_, times| {
            times.retain(|time| now.duration_since(*time) < WINDOW);
            !times.is_empty()
        });
        let times = done.entry(what.into()).or_default();
        if times.len() >= most {
            return Err(refused(429, "Too many attempts. Wait ten minutes."));
        }
        times.push(now);
        Ok(())
    }
}

#[derive(Deserialize)]
struct SetupBody {
    token: String,
    email: String,
    mail: MailServer,
}

#[derive(Deserialize)]
struct SetupCodeBody {
    token: String,
    code: String,
}

#[derive(Deserialize)]
struct EmailBody {
    email: String,
}

#[derive(Deserialize)]
struct CodeBody {
    email: String,
    code: String,
}

#[derive(Deserialize)]
struct EnterBody {
    id: String,
    credential: PublicKeyCredential,
}

#[derive(Deserialize)]
struct RegisterBody {
    id: String,
    name: String,
    credential: RegisterPublicKeyCredential,
}

#[derive(Deserialize)]
struct IdBody {
    id: i64,
}

#[derive(Deserialize)]
struct TokenBody {
    name: String,
    project: String,
}

#[derive(Deserialize)]
struct RoleBody {
    project: String,
    email: String,
    role: Option<Role>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdminBody {
    email: String,
    is_admin: bool,
}

fn denied() -> Problem {
    refused(403, "Your account cannot do that.")
}

impl Accounts {
    /// `url` is the address of the server for the people. Also gives the code to make the first administrator, if there is none.
    pub fn open(file: &Path, url: &Url) -> io::Result<(Self, Option<String>)> {
        Self::with(Store::open(file)?, url)
    }

    fn with(store: Store, url: &Url) -> io::Result<(Self, Option<String>)> {
        let wrong = |error: webauthn_rs::prelude::WebauthnError| io::Error::other(format!("Passkeys do not work with that address: {error}"));
        let host = url.host_str().unwrap_or_default();
        let webauthn = WebauthnBuilder::new(host, url).and_then(|builder| builder.rp_name("onesight").build()).map_err(wrong)?;
        let token = if store.has_admin()? { None } else { Some(secret()) };
        let setup = token.as_deref().map(|token| Setup { token: hash(token), expires: now() + SETUP_LASTS, pending: None });
        let accounts = Self {
            store,
            address: url.origin().ascii_serialization(),
            is_https: url.scheme() == "https",
            webauthn,
            ceremonies: Mutex::default(),
            setup: Mutex::new(setup),
            limits: Limits::default(),
        };
        Ok((accounts, token))
    }

    /// Another site of the same domain cannot change a cookie with `__Host-`.
    fn cookie(&self) -> &'static str {
        if self.is_https { "__Host-onesight" } else { "onesight" }
    }

    fn session_of(&self, headers: &HeaderMap) -> Option<String> {
        let mut pairs = headers.get_all(header::COOKIE).iter().filter_map(|value| value.to_str().ok()).flat_map(|value| value.split(';'));
        pairs.find_map(|pair| pair.trim().split_once('=').filter(|(name, _)| *name == self.cookie()).map(|(_, value)| hash(value)))
    }

    fn who(&self, account: Account) -> io::Result<Who> {
        let roles = self.store.roles(&account.email)?.into_iter().collect();
        Ok(Who { email: account.email, is_admin: account.is_admin, roles })
    }

    /// Who is asking, by their session.
    pub fn identify(&self, request: &Request) -> io::Result<Option<Who>> {
        let Some(session) = self.session_of(&request.headers) else { return Ok(None) };
        self.store.session(&session, now())?.map(|account| self.who(account)).transpose()
    }

    /// Who is asking, by a token, and the only project that it is for.
    pub fn identify_token(&self, request: &Request) -> io::Result<Option<(Who, String)>> {
        let given = request.headers.get(header::AUTHORIZATION).and_then(|value| value.to_str().ok());
        let Some(given) = given.and_then(|value| value.strip_prefix("Bearer ")).filter(|given| given.starts_with(TOKEN)) else { return Ok(None) };
        let Some(token) = self.store.use_token(&hash(given), now())? else { return Ok(None) };
        let Some(account) = self.store.account(&token.email)? else { return Ok(None) };
        Ok(Some((self.who(account)?, token.project)))
    }

    /// Answers with a session.
    fn enter(&self, email: &str) -> Answer {
        let session = secret();
        self.store.add_session(&hash(&session), email, now(), now() + SESSION_LASTS)?;
        self.with_cookie(&session, SESSION_LASTS)
    }

    fn with_cookie(&self, value: &str, lasts: i64) -> Answer {
        let secure = if self.is_https { "; Secure" } else { "" };
        let cookie = format!("{}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={lasts}{secure}", self.cookie());
        let mut answer = send_json(200, &json!({}))?;
        answer.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_str(&cookie).map_err(io::Error::other)?);
        Ok(answer)
    }

    /// What can be asked without a session. `None` if it is something else.
    pub fn answer_anyone(self: &Arc<Self>, request: &Request) -> Option<Answer> {
        if request.path() == "/api/account" && request.method == Method::GET {
            return Some(self.show(request));
        }
        if request.method != Method::POST {
            return None;
        }
        Some(match request.path() {
            "/api/account/setup" => self.start_setup(request),
            "/api/account/setup/code" => self.finish_setup(request),
            "/api/account/code" => self.send_code(request),
            "/api/account/enter" => self.enter_with_code(request),
            "/api/account/passkey" => self.start_passkey(request),
            "/api/account/passkey/enter" => self.enter_with_passkey(request),
            "/api/account/leave" => self.leave(request),
            _ => return None,
        })
    }

    fn show(&self, request: &Request) -> Answer {
        let Some(who) = self.identify(request)? else { return send_json(200, &json!({ "needsSetup": lock(&self.setup).is_some() })) };
        let (passkeys, tokens) = (self.store.passkeys(&who.email)?, self.store.tokens(&who.email)?);
        send_json(200, &json!({ "email": who.email, "isAdmin": who.is_admin, "passkeys": passkeys, "tokens": tokens }))
    }

    /// Takes who will be the first administrator and the mail server, and tries both.
    fn start_setup(&self, request: &Request) -> Answer {
        let SetupBody { token, email, mail } = read_json(request)?;
        self.check_setup(&token)?;
        let email = email_of(&email)?;
        let (code, hash) = new_code(&email);
        self.mail_code(&mail, &email, &code).map_err(|error| refused(422, &error))?;
        if let Some(setup) = &mut *lock(&self.setup) {
            setup.pending = Some(Pending { email, mail, hash, attempts: 0, expires: now() + CODE_LASTS });
        }
        send_json(200, &json!({}))
    }

    fn finish_setup(&self, request: &Request) -> Answer {
        let SetupCodeBody { token, code } = read_json(request)?;
        self.check_setup(&token)?;
        let mut setup = lock(&self.setup);
        let pending = setup.as_mut().and_then(|setup| setup.pending.as_mut());
        let Some(pending) = pending.filter(|pending| pending.expires > now() && pending.attempts < MAX_ATTEMPTS) else {
            return Err(refused(422, "That code is not valid any more. Ask for another one."));
        };
        pending.attempts += 1;
        if !is_code(&pending.hash, &pending.email, &code) {
            return Err(refused(422, WRONG_CODE));
        }
        let (email, mail) = (pending.email.clone(), serde_json::to_string(&pending.mail).map_err(io::Error::from)?);
        self.store.set_setting(MAIL, &mail)?;
        self.store.add_account(&email, true, &Uuid::new_v4().to_string(), now())?;
        self.store.set_admin(&email, true)?;
        *setup = None;
        drop(setup);
        self.enter(&email)
    }

    fn check_setup(&self, token: &str) -> Result<(), Problem> {
        self.limits.check("setup", 20)?;
        match &*lock(&self.setup) {
            None => Err(refused(409, "This server has an administrator already.")),
            Some(setup) if setup.expires > now() && is_same(&setup.token, &hash(token.trim())) => Ok(()),
            Some(_) => Err(refused(403, "That is not the code of this server, or it expired. Start onesight again to have another one.")),
        }
    }

    fn mail_code(&self, mail: &MailServer, email: &str, code: &str) -> Result<(), String> {
        let (address, minutes) = (&self.address, CODE_LASTS / MINUTE);
        let text =
            format!("{code} is your code to enter in onesight, at {address}\n\nIt lasts {minutes} minutes. If you did not ask for it, ignore this mail.\n");
        mail.send(email, &format!("{code} is your code for onesight"), text)
    }

    fn mail_server(&self) -> io::Result<Option<MailServer>> {
        Ok(self.store.setting(MAIL)?.map(|text| serde_json::from_str(&text)).transpose()?)
    }

    /// The answer is the same without an account, and takes the same.
    fn send_code(self: &Arc<Self>, request: &Request) -> Answer {
        let email = email_of(&read_json::<EmailBody>(request)?.email)?;
        // Only so that it does not fill the memory: with a low number, anyone could keep all the others out.
        self.limits.check("codes", 1000)?;
        self.limits.check(&format!("code {email}"), 5)?;
        let (code, hash) = new_code(&email);
        if self.store.account(&email)?.is_some() {
            self.store.set_code(&email, &hash, now() + CODE_LASTS)?;
            if let Some(mail) = self.mail_server()? {
                let accounts = Arc::clone(self);
                std::thread::spawn(move || {
                    if let Err(error) = accounts.mail_code(&mail, &email, &code) {
                        eprintln!("{error}");
                    }
                });
            }
        }
        send_json(200, &json!({}))
    }

    fn enter_with_code(&self, request: &Request) -> Answer {
        let CodeBody { email, code } = read_json(request)?;
        let email = email_of(&email)?;
        self.limits.check("enter", 1000)?;
        self.limits.check(&format!("enter {email}"), 20)?;
        let is_right = match self.store.try_code(&email, now())? {
            Some(saved) => saved.attempts <= MAX_ATTEMPTS && is_code(&saved.hash, &email, &code) && self.store.use_code(&email, &saved.hash)?,
            None => false,
        };
        if is_right { self.enter(&email) } else { Err(refused(422, WRONG_CODE)) }
    }

    fn keep(&self, ceremony: Ceremony) -> Result<String, Problem> {
        let mut ceremonies = lock(&self.ceremonies);
        ceremonies.retain(|_, (expires, _)| *expires > now());
        if ceremonies.len() >= MAX_CEREMONIES {
            return Err(refused(429, "Too many people are entering. Try again in a few minutes."));
        }
        let id = secret();
        ceremonies.insert(id.clone(), (now() + CEREMONY_LASTS, ceremony));
        Ok(id)
    }

    fn take(&self, id: &str) -> Option<Ceremony> {
        lock(&self.ceremonies).remove(id).filter(|(expires, _)| *expires > now()).map(|(_, ceremony)| ceremony)
    }

    /// The browser offers the passkeys that it has for this site, and the one that is chosen says who it is.
    fn start_passkey(&self, request: &Request) -> Answer {
        crate::local::json_of(request)?;
        let (options, state) = self.webauthn.start_discoverable_authentication().map_err(io::Error::other)?;
        let id = self.keep(Ceremony::Enter(state))?;
        send_json(200, &json!({ "id": id, "options": serde_json::to_value(options).map_err(io::Error::from)?["publicKey"] }))
    }

    fn enter_with_passkey(&self, request: &Request) -> Answer {
        let EnterBody { id, credential } = read_json(request)?;
        let wrong = || refused(422, "That passkey is not of an account of this server.");
        let Some(Ceremony::Enter(state)) = self.take(&id) else { return Err(refused(422, "It took too long. Try again.")) };
        let (handle, key) = self.webauthn.identify_discoverable_authentication(&credential).map_err(|_| wrong())?;
        let saved = self.store.passkey(&BASE64_URL_SAFE_NO_PAD.encode(key))?.ok_or_else(wrong)?;
        let account = self.store.account(&saved.email)?.filter(|account| account.handle == handle.to_string()).ok_or_else(wrong)?;
        let mut passkey: Passkey = serde_json::from_str(&saved.passkey).map_err(io::Error::from)?;
        // The other one needs what the library only gives behind a feature for what is dangerous.
        #[allow(deprecated)]
        let result = self.webauthn.finish_discoverable_authentication(&credential, state, &[DiscoverableKey::from(&passkey)]);
        let result = result.map_err(|_| wrong())?;
        passkey.update_credential(&result);
        self.store.use_passkey(saved.id, &serde_json::to_string(&passkey).map_err(io::Error::from)?, now())?;
        self.enter(&account.email)
    }

    fn leave(&self, request: &Request) -> Answer {
        crate::local::json_of(request)?;
        if let Some(session) = self.session_of(&request.headers) {
            self.store.remove_session(&session)?;
        }
        self.with_cookie("", 0)
    }

    /// What needs a session, and is of the accounts. `None` if it is something else. `projects` are the ones that exist.
    pub fn answer(&self, request: &Request, who: &Who, projects: impl FnOnce() -> io::Result<Vec<String>>) -> Option<Answer> {
        let is_post = request.method == Method::POST;
        Some(match request.path() {
            "/api/account/passkeys/start" if is_post => self.start_register(request, who),
            "/api/account/passkeys" if is_post => self.register(request, who),
            "/api/account/passkeys/remove" if is_post => {
                read_json(request).and_then(|IdBody { id }| Ok(self.store.remove_passkey(&who.email, id)?)).and_then(|()| send_json(200, &json!({})))
            }
            "/api/account/tokens" if is_post => self.add_token(request, who),
            "/api/account/tokens/remove" if is_post => {
                read_json(request).and_then(|IdBody { id }| Ok(self.store.remove_token(&who.email, id)?)).and_then(|()| send_json(200, &json!({})))
            }
            "/api/people" if is_post => self.set_role(request, who, projects),
            "/api/people" => {
                let project = request.query("project").unwrap_or_default();
                if who.role(&project) < Some(Role::Owner) {
                    return Some(Err(denied()));
                }
                self.store.members(&project).map_err(Problem::from).and_then(|people| send_json(200, &people))
            }
            path if path.starts_with("/api/accounts") => {
                if !who.is_admin {
                    return Some(Err(denied()));
                }
                match path {
                    "/api/accounts" if is_post => self.set_admin(request),
                    "/api/accounts" => self.show_accounts(),
                    "/api/accounts/remove" if is_post => self.remove_account(request),
                    "/api/accounts/mail" if is_post => self.set_mail(request, who),
                    _ => Ok(not_found()),
                }
            }
            _ => return None,
        })
    }

    fn start_register(&self, request: &Request, who: &Who) -> Answer {
        crate::local::json_of(request)?;
        let account = self.store.account(&who.email)?.ok_or_else(denied)?;
        let handle = Uuid::parse_str(&account.handle).map_err(io::Error::other)?;
        let known = self.store.passkeys(&who.email)?;
        let known = known.iter().filter_map(|saved| serde_json::from_str::<Passkey>(&saved.passkey).ok()).map(|passkey| passkey.cred_id().clone()).collect();
        let (options, state) = self.webauthn.start_passkey_registration(handle, &who.email, &who.email, Some(known)).map_err(io::Error::other)?;
        let mut options = serde_json::to_value(options).map_err(io::Error::from)?["publicKey"].take();
        // It has to know whose it is, because nobody types the email.
        options["authenticatorSelection"]["residentKey"] = "required".into();
        options["authenticatorSelection"]["requireResidentKey"] = true.into();
        let id = self.keep(Ceremony::Register { email: who.email.clone(), state })?;
        send_json(200, &json!({ "id": id, "options": options }))
    }

    fn register(&self, request: &Request, who: &Who) -> Answer {
        let RegisterBody { id, name, credential } = read_json(request)?;
        let name = name_of(&name)?;
        let Some(Ceremony::Register { email, state }) = self.take(&id) else { return Err(refused(422, "It took too long. Try again.")) };
        if email != who.email {
            return Err(denied());
        }
        let passkey = self.webauthn.finish_passkey_registration(&credential, &state).map_err(|_| refused(422, "That passkey cannot be used here."))?;
        let key = BASE64_URL_SAFE_NO_PAD.encode(passkey.cred_id().as_slice());
        self.store.add_passkey(&email, &key, &serde_json::to_string(&passkey).map_err(io::Error::from)?, &name, now())?;
        send_json(200, &json!({}))
    }

    /// The token is only shown now.
    fn add_token(&self, request: &Request, who: &Who) -> Answer {
        let TokenBody { name, project } = read_json(request)?;
        let name = name_of(&name)?;
        if who.role(&project).is_none() {
            return Err(denied());
        }
        if self.store.tokens(&who.email)?.len() >= 100 {
            return Err(refused(422, "You have too many tokens. Delete one first."));
        }
        let token = format!("{TOKEN}{}", secret());
        self.store.add_token(&hash(&token), &who.email, &project, &name, now())?;
        send_json(200, &json!({ "token": token }))
    }

    /// Adds a person to a project, with an account if they have none, or gives them another role, or none.
    fn set_role(&self, request: &Request, who: &Who, projects: impl FnOnce() -> io::Result<Vec<String>>) -> Answer {
        let RoleBody { project, email, role } = read_json(request)?;
        let email = email_of(&email)?;
        if who.role(&project) < Some(Role::Owner) {
            return Err(denied());
        }
        if project.is_empty() || !projects()?.contains(&project) {
            return Err(refused(422, "There is no project to share there."));
        }
        let mut problem = None;
        if role.is_some() {
            let is_member = self.store.members(&project)?.iter().any(|member| member.email == email);
            if !is_member {
                self.limits.check(&format!("invite {}", who.email), 50)?;
            }
            self.store.add_account(&email, false, &Uuid::new_v4().to_string(), now())?;
            self.store.set_role(&project, &email, role)?;
            if !is_member && email != who.email {
                problem = self.invite(&email, &who.email, &project).err();
            }
        } else {
            self.store.set_role(&project, &email, None)?;
        }
        send_json(200, &json!({ "problem": problem }))
    }

    fn invite(&self, email: &str, from: &str, project: &str) -> Result<(), String> {
        let mail = self.mail_server().map_err(|error| error.to_string())?.ok_or("There is no mail server.")?;
        let address = &self.address;
        let text = format!("{from} shares the project \"{project}\" of onesight with you.\n\nEnter with this email at {address}\n");
        mail.send(email, "A project of onesight for you", text)
    }

    fn show_accounts(&self) -> Answer {
        let mut accounts = Vec::new();
        for account in self.store.accounts()? {
            let projects: Vec<String> = self.store.roles(&account.email)?.into_iter().map(|(project, _)| project).collect();
            accounts.push(json!({ "email": account.email, "isAdmin": account.is_admin, "projects": projects }));
        }
        let mut mail = serde_json::to_value(self.mail_server()?).map_err(io::Error::from)?;
        if let Value::Object(mail) = &mut mail {
            mail.remove("password");
        }
        send_json(200, &json!({ "accounts": accounts, "mail": mail }))
    }

    fn set_admin(&self, request: &Request) -> Answer {
        let AdminBody { email, is_admin } = read_json(request)?;
        let email = email_of(&email)?;
        self.store.add_account(&email, false, &Uuid::new_v4().to_string(), now())?;
        if self.store.set_admin(&email, is_admin)? { send_json(200, &json!({})) } else { Err(refused(422, LAST_ADMIN)) }
    }

    fn remove_account(&self, request: &Request) -> Answer {
        let email = email_of(&read_json::<EmailBody>(request)?.email)?;
        if self.store.remove_account(&email)? { send_json(200, &json!({})) } else { Err(refused(422, LAST_ADMIN)) }
    }

    /// Only if a mail for who changes it can be sent. Without a password, it is the one before, if it is for the same server.
    fn set_mail(&self, request: &Request, who: &Who) -> Answer {
        let mut mail: MailServer = read_json(request)?;
        if mail.password.is_empty()
            && let Some(old) = self.mail_server()?.filter(|old| old.host == mail.host && old.username == mail.username)
        {
            mail.password = old.password;
        }
        let text = format!("The mail of onesight, at {}, comes from here now.\n", self.address);
        mail.send(&who.email, "The mail of onesight works", text).map_err(|error| refused(422, &error))?;
        self.store.set_setting(MAIL, &serde_json::to_string(&mail).map_err(io::Error::from)?)?;
        send_json(200, &json!({}))
    }
}

const WRONG_CODE: &str = "That code is not right, or it expired.";
const LAST_ADMIN: &str = "It is the only administrator, or it is not there any more.";
