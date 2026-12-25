//! What is saved about the people of a server, in SQLite. The designs are not here.

use std::io;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use rusqlite::{Connection, OptionalExtension, Params, Row, params};
use serde::{Deserialize, Serialize};

const VERSION: i64 = 1;
const SCHEMA: &str = "
CREATE TABLE accounts (email TEXT PRIMARY KEY, is_admin INTEGER NOT NULL, handle TEXT NOT NULL UNIQUE, created INTEGER NOT NULL) STRICT;
CREATE TABLE codes (email TEXT PRIMARY KEY REFERENCES accounts ON DELETE CASCADE, hash TEXT NOT NULL, attempts INTEGER NOT NULL, expires INTEGER NOT NULL) STRICT;
CREATE TABLE sessions (hash TEXT PRIMARY KEY, email TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, expires INTEGER NOT NULL) STRICT;
CREATE TABLE passkeys (
    id INTEGER PRIMARY KEY, email TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
    credential TEXT NOT NULL UNIQUE, passkey TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER
) STRICT;
CREATE TABLE members (
    project TEXT NOT NULL, email TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, role TEXT NOT NULL, PRIMARY KEY (project, email)
) STRICT;
CREATE TABLE tokens (
    id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, email TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
    project TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER
) STRICT;
CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
";

/// What a person can do in a project. The order is the one of what they can do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// Changes what is in it.
    Editor,
    /// Also its people and its name, and deletes it.
    Owner,
}

impl Role {
    fn word(self) -> &'static str {
        match self {
            Self::Editor => "editor",
            Self::Owner => "owner",
        }
    }

    fn read(word: &str) -> Self {
        if word == "owner" { Self::Owner } else { Self::Editor }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub email: String,
    pub is_admin: bool,
    /// What a passkey knows the account by.
    #[serde(skip)]
    pub handle: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Member {
    pub email: String,
    pub role: Role,
}

#[derive(Clone, Debug, Serialize)]
pub struct SavedPasskey {
    pub id: i64,
    pub name: String,
    pub created: i64,
    pub used: Option<i64>,
    #[serde(skip)]
    pub email: String,
    /// JSON.
    #[serde(skip)]
    pub passkey: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Token {
    pub id: i64,
    pub name: String,
    pub project: String,
    pub created: i64,
    pub used: Option<i64>,
    #[serde(skip)]
    pub email: String,
}

/// The code that was sent last to an account.
pub struct Code {
    pub hash: String,
    pub attempts: i64,
}

pub struct Store(Mutex<Connection>);

type Result<T> = io::Result<T>;

fn failed(error: rusqlite::Error) -> io::Error {
    io::Error::other(format!("The accounts could not be read or saved: {error}"))
}

fn account(row: &Row<'_>) -> rusqlite::Result<Account> {
    Ok(Account { email: row.get(0)?, is_admin: row.get(1)?, handle: row.get(2)? })
}

fn passkey(row: &Row<'_>) -> rusqlite::Result<SavedPasskey> {
    Ok(SavedPasskey { id: row.get(0)?, email: row.get(1)?, passkey: row.get(2)?, name: row.get(3)?, created: row.get(4)?, used: row.get(5)? })
}

fn token(row: &Row<'_>) -> rusqlite::Result<Token> {
    Ok(Token { id: row.get(0)?, email: row.get(1)?, project: row.get(2)?, name: row.get(3)?, created: row.get(4)?, used: row.get(5)? })
}

const PASSKEY: &str = "SELECT id, email, passkey, name, created, used FROM passkeys";
const TOKEN: &str = "SELECT id, email, project, name, created, used FROM tokens";

impl Store {
    /// Only its user can read the file: it has the password of the mail server.
    pub fn open(file: &Path) -> Result<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(file)?;
            std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600))?;
        }
        Self::prepare(Connection::open(file).map_err(failed)?)
    }

    pub fn in_memory() -> Result<Self> {
        Self::prepare(Connection::open_in_memory().map_err(failed)?)
    }

    fn prepare(connection: Connection) -> Result<Self> {
        let start = || -> rusqlite::Result<i64> {
            connection.busy_timeout(std::time::Duration::from_secs(5))?;
            connection.pragma_update(None, "journal_mode", "WAL")?;
            connection.pragma_update(None, "foreign_keys", true)?;
            let version = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
            if version == 0 {
                connection.execute_batch(&format!("BEGIN; {SCHEMA} PRAGMA user_version = {VERSION}; COMMIT;"))?;
            }
            Ok(version)
        };
        let version = start().map_err(failed)?;
        if version > VERSION {
            return Err(io::Error::other("The accounts are of a later version of onesight."));
        }
        Ok(Self(Mutex::new(connection)))
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        // Each change is whole or is not, also if something fails in the middle.
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Gives how many changed.
    fn change(&self, sql: &str, values: impl Params) -> Result<usize> {
        self.lock().execute(sql, values).map_err(failed)
    }

    fn one<T>(&self, sql: &str, values: impl Params, read: impl FnOnce(&Row<'_>) -> rusqlite::Result<T>) -> Result<Option<T>> {
        self.lock().query_row(sql, values, read).optional().map_err(failed)
    }

    fn all<T>(&self, sql: &str, values: impl Params, read: impl FnMut(&Row<'_>) -> rusqlite::Result<T>) -> Result<Vec<T>> {
        let connection = self.lock();
        let mut statement = connection.prepare(sql).map_err(failed)?;
        let rows = statement.query_map(values, read).map_err(failed)?;
        rows.collect::<rusqlite::Result<_>>().map_err(failed)
    }

    pub fn has_admin(&self) -> Result<bool> {
        Ok(self.one("SELECT 1 FROM accounts WHERE is_admin", [], |_| Ok(()))?.is_some())
    }

    pub fn account(&self, email: &str) -> Result<Option<Account>> {
        self.one("SELECT email, is_admin, handle FROM accounts WHERE email = ?1", [email], account)
    }

    pub fn accounts(&self) -> Result<Vec<Account>> {
        self.all("SELECT email, is_admin, handle FROM accounts ORDER BY email", [], account)
    }

    /// Does nothing if it is there. Tells whether it is new.
    pub fn add_account(&self, email: &str, is_admin: bool, handle: &str, now: i64) -> Result<bool> {
        Ok(self.change("INSERT OR IGNORE INTO accounts VALUES (?1, ?2, ?3, ?4)", params![email, is_admin, handle, now])? > 0)
    }

    /// `false` if nobody else would be an administrator.
    pub fn set_admin(&self, email: &str, is_admin: bool) -> Result<bool> {
        let sql =
            "UPDATE accounts SET is_admin = ?2 WHERE email = ?1 AND (?2 OR NOT is_admin OR EXISTS (SELECT 1 FROM accounts WHERE is_admin AND email <> ?1))";
        Ok(self.change(sql, params![email, is_admin])? > 0)
    }

    /// With all that is theirs. `false` if nobody else would be an administrator.
    pub fn remove_account(&self, email: &str) -> Result<bool> {
        let sql = "DELETE FROM accounts WHERE email = ?1 AND (NOT is_admin OR EXISTS (SELECT 1 FROM accounts WHERE is_admin AND email <> ?1))";
        Ok(self.change(sql, [email])? > 0)
    }

    /// It takes the place of the one before.
    pub fn set_code(&self, email: &str, hash: &str, expires: i64) -> Result<()> {
        self.change("INSERT OR REPLACE INTO codes VALUES (?1, ?2, 0, ?3)", params![email, hash, expires]).map(drop)
    }

    /// Counts the attempt before anybody knows if it is right, so that many at once are not more than their number.
    pub fn try_code(&self, email: &str, now: i64) -> Result<Option<Code>> {
        let sql = "UPDATE codes SET attempts = attempts + 1 WHERE email = ?1 AND expires > ?2 RETURNING hash, attempts";
        self.one(sql, params![email, now], |row| Ok(Code { hash: row.get(0)?, attempts: row.get(1)? }))
    }

    /// `false` if somebody used it before.
    pub fn use_code(&self, email: &str, hash: &str) -> Result<bool> {
        Ok(self.change("DELETE FROM codes WHERE email = ?1 AND hash = ?2", [email, hash])? > 0)
    }

    pub fn add_session(&self, hash: &str, email: &str, now: i64, expires: i64) -> Result<()> {
        self.change("DELETE FROM sessions WHERE expires <= ?1", [now])?;
        self.change("INSERT INTO sessions VALUES (?1, ?2, ?3)", params![hash, email, expires]).map(drop)
    }

    pub fn session(&self, hash: &str, now: i64) -> Result<Option<Account>> {
        let sql = "SELECT email, is_admin, handle FROM sessions JOIN accounts USING (email) WHERE hash = ?1 AND expires > ?2";
        self.one(sql, params![hash, now], account)
    }

    pub fn remove_session(&self, hash: &str) -> Result<()> {
        self.change("DELETE FROM sessions WHERE hash = ?1", [hash]).map(drop)
    }

    pub fn roles(&self, email: &str) -> Result<Vec<(String, Role)>> {
        self.all("SELECT project, role FROM members WHERE email = ?1 ORDER BY project", [email], |row| Ok((row.get(0)?, Role::read(row.get_ref(1)?.as_str()?))))
    }

    pub fn members(&self, project: &str) -> Result<Vec<Member>> {
        self.all("SELECT email, role FROM members WHERE project = ?1 ORDER BY email", [project], |row| {
            Ok(Member { email: row.get(0)?, role: Role::read(row.get_ref(1)?.as_str()?) })
        })
    }

    /// Without a role, the person leaves the project.
    pub fn set_role(&self, project: &str, email: &str, role: Option<Role>) -> Result<()> {
        match role {
            Some(role) => self.change("INSERT OR REPLACE INTO members VALUES (?1, ?2, ?3)", [project, email, role.word()]),
            None => self.change("DELETE FROM members WHERE project = ?1 AND email = ?2", [project, email]),
        }
        .map(drop)
    }

    /// A new project in the place of an old one is not for its people.
    pub fn forget_project(&self, project: &str) -> Result<()> {
        self.change("DELETE FROM members WHERE project = ?1", [project])?;
        self.change("DELETE FROM tokens WHERE project = ?1", [project]).map(drop)
    }

    pub fn passkeys(&self, email: &str) -> Result<Vec<SavedPasskey>> {
        self.all(&format!("{PASSKEY} WHERE email = ?1 ORDER BY id"), [email], passkey)
    }

    pub fn passkey(&self, credential: &str) -> Result<Option<SavedPasskey>> {
        self.one(&format!("{PASSKEY} WHERE credential = ?1"), [credential], passkey)
    }

    pub fn add_passkey(&self, email: &str, credential: &str, passkey: &str, name: &str, now: i64) -> Result<()> {
        let sql = "INSERT INTO passkeys (email, credential, passkey, name, created) VALUES (?1, ?2, ?3, ?4, ?5)";
        self.change(sql, params![email, credential, passkey, name, now]).map(drop)
    }

    /// With its new counter.
    pub fn use_passkey(&self, id: i64, passkey: &str, now: i64) -> Result<()> {
        self.change("UPDATE passkeys SET passkey = ?2, used = ?3 WHERE id = ?1", params![id, passkey, now]).map(drop)
    }

    pub fn remove_passkey(&self, email: &str, id: i64) -> Result<()> {
        self.change("DELETE FROM passkeys WHERE email = ?1 AND id = ?2", params![email, id]).map(drop)
    }

    pub fn tokens(&self, email: &str) -> Result<Vec<Token>> {
        self.all(&format!("{TOKEN} WHERE email = ?1 ORDER BY id"), [email], token)
    }

    pub fn add_token(&self, hash: &str, email: &str, project: &str, name: &str, now: i64) -> Result<()> {
        let sql = "INSERT INTO tokens (hash, email, project, name, created) VALUES (?1, ?2, ?3, ?4, ?5)";
        self.change(sql, params![hash, email, project, name, now]).map(drop)
    }

    pub fn use_token(&self, hash: &str, now: i64) -> Result<Option<Token>> {
        self.one("UPDATE tokens SET used = ?2 WHERE hash = ?1 RETURNING id, email, project, name, created, used", params![hash, now], token)
    }

    pub fn remove_token(&self, email: &str, id: i64) -> Result<()> {
        self.change("DELETE FROM tokens WHERE email = ?1 AND id = ?2", params![email, id]).map(drop)
    }

    pub fn setting(&self, name: &str) -> Result<Option<String>> {
        self.one("SELECT value FROM settings WHERE name = ?1", [name], |row| row.get(0))
    }

    pub fn set_setting(&self, name: &str, value: &str) -> Result<()> {
        self.change("INSERT OR REPLACE INTO settings VALUES (?1, ?2)", [name, value]).map(drop)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn store() -> Store {
        let store = Store::in_memory().unwrap();
        for (email, is_admin) in [("ana@example.com", true), ("leo@example.com", false)] {
            assert!(store.add_account(email, is_admin, email, 1).unwrap());
        }
        store
    }

    #[test]
    fn there_is_always_an_administrator() {
        let store = store();
        assert!(!store.set_admin("ana@example.com", false).unwrap());
        assert!(!store.remove_account("ana@example.com").unwrap());
        assert!(store.set_admin("leo@example.com", true).unwrap());
        assert!(store.set_admin("ana@example.com", false).unwrap());
        assert!(store.remove_account("ana@example.com").unwrap());
        assert!(!store.remove_account("leo@example.com").unwrap());
    }

    #[test]
    fn an_account_leaves_with_all_that_is_theirs() {
        let store = store();
        store.set_role("acme", "leo@example.com", Some(Role::Owner)).unwrap();
        store.add_session("a", "leo@example.com", 1, 100).unwrap();
        store.add_token("b", "leo@example.com", "acme", "Claude", 1).unwrap();
        store.add_passkey("leo@example.com", "c", "{}", "Phone", 1).unwrap();
        assert_eq!(store.session("a", 99).unwrap().unwrap().email, "leo@example.com");
        assert!(store.session("a", 100).unwrap().is_none());
        assert!(store.remove_account("leo@example.com").unwrap());
        assert!(store.session("a", 50).unwrap().is_none() && store.use_token("b", 2).unwrap().is_none() && store.passkey("c").unwrap().is_none());
        assert!(store.members("acme").unwrap().is_empty());
    }

    #[test]
    fn a_code_is_used_once() {
        let store = store();
        store.set_code("ana@example.com", "old", 100).unwrap();
        store.set_code("ana@example.com", "new", 100).unwrap();
        assert_eq!(store.try_code("ana@example.com", 1).unwrap().map(|code| (code.hash, code.attempts)), Some(("new".into(), 1)));
        assert_eq!(store.try_code("ana@example.com", 1).unwrap().map(|code| code.attempts), Some(2));
        assert!(store.try_code("ana@example.com", 100).unwrap().is_none());
        assert!(store.use_code("ana@example.com", "new").unwrap());
        assert!(!store.use_code("ana@example.com", "new").unwrap());
    }
}
