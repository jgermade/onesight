//! The mail with the codes to enter.

use std::fmt;
use std::time::Duration;

use lettre::message::Mailbox;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{Message, SmtpTransport, Transport};
use serde::{Deserialize, Serialize};

const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tls {
    #[default]
    Starttls,
    Tls,
    /// For a mail server in the same network.
    None,
}

/// The server that sends the mail.
#[derive(Clone, Serialize, Deserialize)]
pub struct MailServer {
    pub host: String,
    pub port: u16,
    /// Who it comes from.
    pub from: String,
    #[serde(default)]
    pub username: String,
    /// It is not given back to the browser.
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub tls: Tls,
}

impl fmt::Debug for MailServer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}", self.host, self.port)
    }
}

impl MailServer {
    pub fn send(&self, to: &str, subject: &str, text: String) -> Result<(), String> {
        let address = |email: &str| email.parse::<Mailbox>().map_err(|_| format!("\"{email}\" is not an email address."));
        let message = Message::builder().from(address(&self.from)?).to(address(to)?).subject(subject).body(text);
        let message = message.map_err(|error| error.to_string())?;
        let failed = |error: lettre::transport::smtp::Error| format!("The mail server did not take the mail: {error}");
        let transport = match self.tls {
            Tls::Starttls => SmtpTransport::starttls_relay(&self.host).map_err(failed)?,
            Tls::Tls => SmtpTransport::relay(&self.host).map_err(failed)?,
            Tls::None => SmtpTransport::builder_dangerous(&self.host),
        };
        let mut transport = transport.port(self.port).timeout(Some(TIMEOUT));
        if !self.username.is_empty() {
            transport = transport.credentials(Credentials::new(self.username.clone(), self.password.clone()));
        }
        transport.build().send(&message).map(drop).map_err(failed)
    }
}
