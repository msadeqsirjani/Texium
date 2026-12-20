//! The emails of the server. Each one carries a link that works once or for a
//! while, and says what to do if the reader did not ask for it.
use super::Server;
use std::sync::Arc;

impl Server {
    /// Send in the background, so a slow mail server never holds up a page.
    /// Returns false when the server has no email.
    pub(super) fn email(self: &Arc<Self>, to: &str, subject: String, text: String) -> bool {
        if self.mail.is_none() {
            return false;
        }
        let (server, to) = (self.clone(), to.to_owned());
        tokio::task::spawn_blocking(move || {
            if let Some(Err(error)) = server
                .mail
                .as_ref()
                .map(|mail| mail.send(&to, &subject, &text))
            {
                eprintln!("{error}");
            }
        });
        true
    }

    pub(super) fn email_confirmation(self: &Arc<Self>, to: &str, name: &str, token: &str) -> bool {
        let link = format!("{}/confirm#{token}", self.origin);
        self.email(
            to,
            "Confirm your email address".into(),
            format!(
                "Hi {name},\n\nPlease confirm your email address on Texium by opening this link:\n\n{link}\n\nThe link works for 7 days. If you did not create an account, you can ignore this email.\n"
            ),
        )
    }

    pub(super) fn email_invite(
        self: &Arc<Self>,
        to: &str,
        sender: &str,
        project: &str,
        link: &str,
    ) -> bool {
        // The subject follows Overleaf's: "PROJECT - shared by NAME".
        self.email(
            to,
            format!("{project} - shared by {sender}"),
            format!(
                "Hi,\n\n{sender} wants to share {project} with you on Texium.\n\nView project: {link}\n\nThe invite works once, for 30 days. If you do not have an account, ask {sender} or an administrator for one.\n"
            ),
        )
    }

    pub(super) fn email_password(self: &Arc<Self>, to: &str, link: &str, activate: bool) -> bool {
        let (subject, text) = if activate {
            (
                "Your Texium account",
                format!("Hi,\n\nAn administrator created a Texium account for {to}. Choose your password here:\n\n{link}\n\nThe link works once, for 7 days.\n"),
            )
        } else {
            (
                "Password reset",
                format!("Hi,\n\nSomeone asked to reset the password of your Texium account. To choose a new one, open this link:\n\n{link}\n\nThe link works once, for 1 hour. If you did not ask for it, you can ignore this email. Your password stays the same.\n"),
            )
        };
        self.email(to, subject.into(), text)
    }
}
