//! Email through an SMTP server, sent with curl, which Texium already uses for
//! downloads. TLS is required, except for a relay on this machine. The password
//! reaches curl through its standard input, never its command line.
use std::{
    io::Write,
    net::IpAddr,
    process::{Command, Stdio},
};

#[derive(Debug)]
pub struct Mailer {
    url: String,
    user: Option<String>,
    password: Option<String>,
    /// The sender as people see it, such as `Texium <tex@example.org>`.
    from: String,
    /// The bare address for the SMTP envelope.
    sender: String,
}

impl Mailer {
    pub fn new(
        url: &str,
        user: Option<String>,
        password: Option<String>,
        from: &str,
    ) -> Result<Self, String> {
        let invalid = || format!("invalid --smtp {url}: use smtps://host:465 or smtp://host:587");
        let (scheme, rest) = url.split_once("://").ok_or_else(invalid)?;
        let host = rest.split(['/', '?']).next().unwrap_or_default();
        let host = match host.strip_prefix('[') {
            Some(inner) => inner.split(']').next().unwrap_or_default(),
            None => host.rsplit_once(':').map_or(host, |(name, _)| name),
        };
        if !matches!(scheme, "smtp" | "smtps")
            || host.is_empty()
            || host.contains('@')
            || url.contains(char::is_whitespace)
        {
            return Err(invalid());
        }
        let sender = address(from).ok_or_else(|| {
            format!("invalid --mail-from {from}: use an address such as tex@example.org or \"Texium <tex@example.org>\"")
        })?;
        if from.contains(['\r', '\n']) {
            return Err("--mail-from must be one line".into());
        }
        let probe = Command::new("curl")
            .arg("--version")
            .output()
            .map_err(|e| format!("Email needs curl: {e}"))?;
        let protocols = String::from_utf8_lossy(&probe.stdout);
        if !protocols
            .lines()
            .any(|line| line.starts_with("Protocols:") && line.contains(" smtps"))
        {
            return Err("This curl cannot send email. Install a curl with SMTP support.".into());
        }
        Ok(Self {
            url: url.trim_end_matches('/').to_owned(),
            user,
            password,
            from: from.to_owned(),
            sender,
        })
    }

    /// Where mail goes, for the start message. It names no password.
    pub fn describe(&self) -> &str {
        &self.url
    }

    fn local(&self) -> bool {
        let rest = self.url.split_once("://").map_or("", |(_, rest)| rest);
        let host = rest.split(['/', ':']).next().unwrap_or_default();
        host == "localhost"
            || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
            || rest.starts_with("[::1]")
    }

    /// Send one plain-text message. The error explains what went wrong.
    pub fn send(&self, to: &str, subject: &str, text: &str) -> Result<(), String> {
        let message = message(&self.from, to, subject, text, std::time::SystemTime::now());
        let mut file = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
        file.write_all(message.as_bytes())
            .map_err(|e| e.to_string())?;
        let mut command = Command::new("curl");
        command
            .args([
                "-q",
                "--silent",
                "--show-error",
                "--crlf",
                "--max-time",
                "30",
                "--proto",
                "=smtp,smtps",
            ])
            .args([
                "--url",
                &self.url,
                "--mail-from",
                &self.sender,
                "--mail-rcpt",
                to,
            ])
            .arg("--upload-file")
            .arg(file.path())
            // Read the password from standard input, as a curl config file.
            .args(["--config", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        if !self.local() {
            command.arg("--ssl-reqd");
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("Could not run curl: {e}"))?;
        let mut config = String::new();
        if let Some(user) = &self.user {
            let secret = format!("{user}:{}", self.password.as_deref().unwrap_or_default());
            config = format!(
                "user = \"{}\"\n",
                secret.replace('\\', "\\\\").replace('"', "\\\"")
            );
        }
        child
            .stdin
            .take()
            .ok_or("curl has no input")?
            .write_all(config.as_bytes())
            .map_err(|e| e.to_string())?;
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(())
        } else {
            Err(format!(
                "The email to {to} failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ))
        }
    }
}

/// The bare address in `Name <address>` or `address`.
fn address(from: &str) -> Option<String> {
    let inner = match (from.rfind('<'), from.ends_with('>')) {
        (Some(start), true) => &from[start + 1..from.len() - 1],
        _ => from,
    };
    let inner = inner.trim();
    let (local, domain) = inner.split_once('@')?;
    (!local.is_empty() && !domain.is_empty() && !inner.contains([' ', '<', '>', '\r', '\n']))
        .then(|| inner.to_owned())
}

/// Header text in RFC 2047 form when it is not plain ASCII. Line breaks never
/// reach a header, so nobody can add headers through a project name.
fn header(text: &str) -> String {
    let text: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    if text.is_ascii() {
        return text;
    }
    format!("=?UTF-8?B?{}?=", base64(text.as_bytes()))
}

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | (*b as u32) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() {
                TABLE[(n >> (18 - 6 * i) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    out
}

fn message(from: &str, to: &str, subject: &str, text: &str, now: std::time::SystemTime) -> String {
    let seconds = now
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_secs());
    let domain = address(from)
        .and_then(|address| address.split_once('@').map(|(_, domain)| domain.to_owned()));
    let mut id = [0u8; 12];
    let _ = getrandom::fill(&mut id);
    let id: String = id.iter().map(|byte| format!("{byte:02x}")).collect();
    format!(
        "From: {from}\nTo: {to}\nSubject: {}\nDate: {}\nMessage-ID: <{id}@{}>\nMIME-Version: 1.0\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: 8bit\nAuto-Submitted: auto-generated\n\n{text}\n",
        header(subject),
        rfc2822(seconds),
        domain.unwrap_or_else(|| "texium".into()),
    )
}

/// A date such as `Sun, 20 Dec 2026 08:05:00 +0000`.
fn rfc2822(seconds: u64) -> String {
    let days = (seconds / 86400) as i64;
    let time = seconds % 86400;
    // Days to a civil date, after Howard Hinnant's algorithm.
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    const DAYS: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    format!(
        "{}, {day:02} {} {year} {:02}:{:02}:{:02} +0000",
        DAYS[days.rem_euclid(7) as usize],
        MONTHS[month as usize - 1],
        time / 3600,
        time / 60 % 60,
        time % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_are_safe_and_well_formed() {
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64("é".as_bytes()), "w6k=");
        assert_eq!(rfc2822(0), "Thu, 01 Jan 1970 00:00:00 +0000");
        assert_eq!(rfc2822(1_798_157_100), "Fri, 25 Dec 2026 00:05:00 +0000");
        assert_eq!(header("Thesis\r\nBcc: eve@x"), "Thesis  Bcc: eve@x");
        assert_eq!(header("Thèse"), "=?UTF-8?B?VGjDqHNl?=");
        assert_eq!(
            address("Texium <tex@example.org>").as_deref(),
            Some("tex@example.org")
        );
        assert_eq!(address("bad"), None);
        let text = message(
            "Texium <tex@example.org>",
            "a@b.org",
            "Thèse",
            "Hello",
            std::time::UNIX_EPOCH,
        );
        assert!(
            text.starts_with("From: Texium <tex@example.org>\nTo: a@b.org\nSubject: =?UTF-8?B?"),
            "{text}"
        );
        assert!(text.contains("@example.org>\n") && text.ends_with("\n\nHello\n"));
    }

    #[test]
    fn addresses_need_a_scheme_and_a_host() {
        for bad in [
            "mail.example.org",
            "http://mail.example.org",
            "smtp://",
            "smtp://u@mail.example.org",
        ] {
            assert!(
                Mailer::new(bad, None, None, "tex@example.org").is_err(),
                "{bad}"
            );
        }
        assert!(Mailer::new("smtps://mail.example.org", None, None, "no address").is_err());
        let local = Mailer::new("smtp://127.0.0.1:2525", None, None, "tex@example.org").unwrap();
        assert!(local.local());
        assert!(
            !Mailer::new("smtp://mail.example.org:587", None, None, "tex@example.org")
                .unwrap()
                .local()
        );
    }
}
