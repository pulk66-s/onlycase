//! # Feature: delivering emails
//!
//! An email leaves through SMTP when `SMTP_URL` is set (`smtp://…` or `smtps://…`), as plain text, or as
//! text + HTML alternatives when it has an HTML version. Without `SMTP_URL` nothing is sent (the mail crate prints the
//! message in development and refuses in production); an unusable `SMTP_URL` makes every delivery fail with its reason
//! (recorded in the email log). Tests capture emails in memory instead.
//!
//! ## What is tested
//! `MailTransport::{from_settings, memory, deliver, sent, clear, is_configured}` (src/mail_transport.rs).
//!
//! ## How
//! The SMTP case talks to a minimal SMTP server started by the test on a local port, which records what it receives.

use std::sync::{Arc, Mutex};

use platform::mail_transport::{MailTransport, OutgoingMail};
use platform::Settings;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

fn mail(html: Option<&str>) -> OutgoingMail {
    OutgoingMail {
        from: "OnlyCase <no-reply@onlycase.local>".into(),
        to: "fan@test.local".into(),
        subject: "Confirm your OnlyCase email address".into(),
        text: "Open this link:\nhttp://localhost:3000/verify?t=abc".into(),
        html: html.map(str::to_string),
    }
}

/// The memory transport keeps every email in order until cleared; it counts as configured.
#[tokio::test]
async fn memory_transport_captures_emails() {
    let t = MailTransport::memory();
    assert!(t.is_configured());
    t.deliver(mail(None)).await.unwrap();
    t.deliver(mail(Some("<p>hi</p>"))).await.unwrap();
    let sent = t.sent();
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[1].html.as_deref(), Some("<p>hi</p>"));
    t.clear();
    assert!(t.sent().is_empty());
}

/// No SMTP_URL (or an empty one): unconfigured, delivery refused with "No SMTP configured"; an unusable URL: every
/// delivery fails with the reason; a failing transport never records anything.
#[tokio::test]
async fn unconfigured_and_failing_transports() {
    for settings in [Settings::development(), Settings::development().with("SMTP_URL", "")] {
        let t = MailTransport::from_settings(&settings);
        assert!(!t.is_configured());
        assert_eq!(t.deliver(mail(None)).await.unwrap_err(), "No SMTP configured");
    }
    let bad = MailTransport::from_settings(&Settings::development().with("SMTP_URL", "ftp://nope"));
    assert!(bad.is_configured());
    assert!(bad.deliver(mail(None)).await.unwrap_err().starts_with("invalid SMTP_URL"));
    let failing = MailTransport::Failing("connection refused".into());
    assert_eq!(failing.deliver(mail(None)).await.unwrap_err(), "connection refused");
    assert!(failing.sent().is_empty());
    failing.clear();
}

/// A one-connection-at-a-time SMTP server that answers OK to everything and records each message's DATA.
async fn fake_smtp() -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let messages = Arc::new(Mutex::new(Vec::new()));
    let store = Arc::clone(&messages);
    tokio::spawn(async move {
        loop {
            let Ok((socket, _)) = listener.accept().await else { return };
            let store = Arc::clone(&store);
            tokio::spawn(async move {
                let (read, mut write) = socket.into_split();
                let mut lines = BufReader::new(read).lines();
                write.write_all(b"220 fake ESMTP\r\n").await.unwrap();
                while let Ok(Some(line)) = lines.next_line().await {
                    let cmd = line.to_ascii_uppercase();
                    if cmd.starts_with("EHLO") || cmd.starts_with("HELO") {
                        write.write_all(b"250-fake\r\n250 8BITMIME\r\n").await.unwrap();
                    } else if cmd == "DATA" {
                        write.write_all(b"354 go on\r\n").await.unwrap();
                        let mut data = String::new();
                        while let Ok(Some(l)) = lines.next_line().await {
                            if l == "." {
                                break;
                            }
                            data.push_str(&l);
                            data.push('\n');
                        }
                        store.lock().unwrap().push(data);
                        write.write_all(b"250 queued\r\n").await.unwrap();
                    } else if cmd == "QUIT" {
                        let _ = write.write_all(b"221 bye\r\n").await;
                        return;
                    } else {
                        write.write_all(b"250 ok\r\n").await.unwrap();
                    }
                }
            });
        }
    });
    (port, messages)
}

/// With SMTP_URL, a text email goes out with its sender, recipient, subject and body; an email with HTML goes out as
/// text + HTML alternatives.
#[tokio::test]
async fn smtp_delivers_text_and_html_alternatives() {
    let (port, messages) = fake_smtp().await;
    let t = MailTransport::from_settings(&Settings::development().with("SMTP_URL", &format!("smtp://127.0.0.1:{port}")));
    assert!(matches!(t, MailTransport::Smtp(_)));
    t.deliver(mail(None)).await.unwrap();
    t.deliver(mail(Some("<p>Open <a href=\"x\">this link</a></p>"))).await.unwrap();
    let got = messages.lock().unwrap().clone();
    assert_eq!(got.len(), 2);
    assert!(got[0].contains("From: OnlyCase <no-reply@onlycase.local>"), "{}", got[0]);
    assert!(got[0].contains("To: fan@test.local"));
    assert!(got[0].contains("Subject: Confirm your OnlyCase email address"));
    assert!(got[0].contains("Content-Type: text/plain"));
    assert!(got[0].contains("http://localhost:3000/verify?t=abc"));
    assert!(got[1].contains("multipart/alternative"));
    assert!(got[1].contains("Content-Type: text/html"));
    assert!(t.sent().is_empty(), "only the memory transport keeps a copy");
}

/// An address that is not an email address fails the delivery with a reason instead of panicking.
#[tokio::test]
async fn invalid_addresses_fail_the_delivery() {
    let (port, _) = fake_smtp().await;
    let t = MailTransport::from_settings(&Settings::development().with("SMTP_URL", &format!("smtp://127.0.0.1:{port}")));
    let mut m = mail(None);
    m.to = "not an address".into();
    assert!(t.deliver(m).await.is_err());
}
