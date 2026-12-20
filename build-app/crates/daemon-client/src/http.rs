//! Plain HTTP to the daemon on 127.0.0.1, with its token in `x-surfers-token` (the event streams take it as `?t=`).

use anyhow::{Result, bail};
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::io::Read;
use std::time::Duration;

#[derive(Clone)]
pub struct Http {
    pub port: u16,
    pub token: String,
    agent: ureq::Agent,
}

/// An answer that wasn't 2xx, with the daemon's own words ({ error }) when it gave some.
#[derive(Debug)]
pub struct HttpError {
    pub status: u16,
    pub message: String,
}
impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.status)
    }
}
impl std::error::Error for HttpError {}

impl Http {
    pub fn new(port: u16, token: &str) -> Self {
        let agent = ureq::Agent::config_builder().http_status_as_error(false).timeout_connect(Some(Duration::from_secs(2))).timeout_global(Some(Duration::from_secs(30))).build().into();
        Http { port, token: token.to_string(), agent }
    }

    pub fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{}", self.port, path)
    }

    /// A URL that carries the token itself, for event streams and files.
    pub fn url_with_token(&self, path: &str) -> String {
        let sep = if path.contains('?') { '&' } else { '?' };
        format!("{}{sep}t={}", self.url(path), self.token)
    }

    fn finish<T: DeserializeOwned>(mut res: ureq::http::Response<ureq::Body>) -> Result<T> {
        let status = res.status().as_u16();
        let body = res.body_mut().read_to_string()?;
        if !(200..300).contains(&status) {
            let message = serde_json::from_str::<serde_json::Value>(&body).ok().and_then(|v| v["error"].as_str().map(String::from)).unwrap_or_else(|| body.chars().take(200).collect());
            return Err(HttpError { status, message }.into());
        }
        Ok(serde_json::from_str(if body.is_empty() { "null" } else { &body })?)
    }

    pub fn get_json<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        let res = self.agent.get(&self.url(path)).header("x-surfers-token", &self.token).call()?;
        Self::finish(res)
    }

    pub fn post_json<T: DeserializeOwned>(&self, path: &str, body: &impl Serialize) -> Result<T> {
        let res = self.agent.post(&self.url(path)).header("x-surfers-token", &self.token).send_json(body)?;
        Self::finish(res)
    }

    pub fn patch_json<T: DeserializeOwned>(&self, path: &str, body: &impl Serialize) -> Result<T> {
        let res = self.agent.patch(&self.url(path)).header("x-surfers-token", &self.token).send_json(body)?;
        Self::finish(res)
    }

    pub fn get_bytes(&self, path: &str) -> Result<Vec<u8>> {
        let mut res = self.agent.get(&self.url(path)).header("x-surfers-token", &self.token).call()?;
        if !res.status().is_success() {
            bail!("{} answered {}", path, res.status());
        }
        let mut out = Vec::new();
        res.body_mut().as_reader().take(64 * 1024 * 1024).read_to_end(&mut out)?;
        Ok(out)
    }

    /// Opens an event stream and calls `each` with every chunk until it ends or `each` says stop.
    pub fn stream(&self, path: &str, mut each: impl FnMut(&str) -> bool) -> Result<()> {
        let agent: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).timeout_connect(Some(Duration::from_secs(2))).build().into();
        let mut res = agent.get(&self.url_with_token(path)).call()?;
        if !res.status().is_success() {
            bail!("{} answered {}", path, res.status());
        }
        let mut reader = res.body_mut().as_reader();
        let mut buf = [0u8; 16 * 1024];
        let mut carry: Vec<u8> = Vec::new();
        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                return Ok(());
            }
            carry.extend_from_slice(&buf[..n]);
            // Only whole UTF-8 characters go on; a split one waits for the next chunk.
            let upto = match std::str::from_utf8(&carry) {
                Ok(_) => carry.len(),
                Err(e) => e.valid_up_to(),
            };
            let text = String::from_utf8_lossy(&carry[..upto]).into_owned();
            carry.drain(..upto);
            if !each(&text) {
                return Ok(());
            }
        }
    }
}
