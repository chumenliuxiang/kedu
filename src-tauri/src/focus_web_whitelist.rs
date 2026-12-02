//! URL matching for explicit browser allowlist rules. Only saved rule targets
//! are persisted. Observed page URLs are evaluated in memory.
use rusqlite::params;
use url::{Host, Url};

use super::Storage;

const URL_ERROR: &str = "请输入有效的 HTTP 或 HTTPS 地址";

fn web_url(target: &str, bare_host_allowed: bool) -> Result<Url, String> {
    let target = target.trim();
    if target.is_empty() || target.len() > 8_192 || target.chars().any(char::is_control) {
        return Err(URL_ERROR.into());
    }
    let input = if bare_host_allowed && !target.contains("://") {
        format!("https://{target}")
    } else {
        target.to_owned()
    };
    let mut url = Url::parse(&input).map_err(|_| URL_ERROR.to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(URL_ERROR.into());
    }
    if let Some(Host::Domain(domain)) = url.host() {
        let domain = domain.trim_end_matches('.');
        if domain.is_empty()
            || domain.split('.').any(|label| {
                label.is_empty()
                    || !label
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            })
        {
            return Err(URL_ERROR.into());
        }
        let domain = domain.to_owned();
        url.set_host(Some(&domain))
            .map_err(|_| URL_ERROR.to_string())?;
    }
    if url.host().is_none() {
        return Err(URL_ERROR.into());
    }
    Ok(url)
}

fn tracking_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    key.starts_with("utm_")
        || matches!(
            key.as_str(),
            "fbclid" | "gclid" | "dclid" | "msclkid" | "igshid" | "mc_cid" | "mc_eid"
        )
}

fn credential_key(key: &str) -> bool {
    matches!(
        key.to_ascii_lowercase().as_str(),
        "token"
            | "access_token"
            | "refresh_token"
            | "id_token"
            | "api_key"
            | "apikey"
            | "authorization"
            | "password"
            | "session_token"
            | "oauth_token"
            | "samlresponse"
            | "x-amz-signature"
            | "x-amz-credential"
            | "x-goog-signature"
            | "x-goog-credential"
    )
}

fn query_key(field: &str) -> String {
    url::form_urlencoded::parse(field.as_bytes())
        .next()
        .map_or_else(String::new, |(key, _)| key.into_owned())
}

fn exact_page(mut url: Url) -> Result<String, String> {
    let clean_query = if let Some(query) = url.query() {
        let mut kept = Vec::new();
        for field in query.split('&').filter(|field| !field.is_empty()) {
            let key = query_key(field);
            if credential_key(&key) {
                return Err(
                    "这个地址含有登录凭据，不能保存为指定页面。请选择网站或网址路径。".into(),
                );
            }
            if !tracking_key(&key) {
                kept.push(field);
            }
        }
        (!kept.is_empty()).then(|| kept.join("&"))
    } else {
        None
    };
    if url.fragment().is_some_and(|fragment| {
        fragment
            .split(['?', '&'])
            .any(|field| field.contains('=') && credential_key(&query_key(field)))
    }) {
        return Err("这个地址含有登录凭据，不能保存为指定页面。请选择网站或网址路径。".into());
    }
    url.set_query(clean_query.as_deref());
    if url.fragment() == Some("") {
        url.set_fragment(None);
    }
    Ok(url.into())
}

pub(crate) fn normalized_web_rule(kind: &str, target: &str) -> Result<String, String> {
    let mut url = web_url(target, kind == "website")?;
    match kind {
        "website" => url
            .host_str()
            .map(str::to_owned)
            .ok_or_else(|| URL_ERROR.into()),
        "website-page" => exact_page(url),
        "website-path" => {
            url.set_query(None);
            url.set_fragment(None);
            // Remove a redundant trailing path separator without round-tripping
            // through set_path, which could alter already escaped segments.
            Ok(url.as_str().trim_end_matches('/').to_owned())
        }
        _ => Err("未知的网站白名单范围".into()),
    }
}

fn rule_matches(kind: &str, target: &str, page: &Url, exact: Option<&str>) -> bool {
    match kind {
        "website" => {
            let Some(host) = page.host_str() else {
                return false;
            };
            if host == target {
                return true;
            }
            matches!(page.host(), Some(Host::Domain(_)))
                && host
                    .strip_suffix(target)
                    .is_some_and(|prefix| prefix.ends_with('.'))
        }
        "website-page" => exact == Some(target),
        "website-path" => web_url(target, false).is_ok_and(|rule| {
            if page.origin() != rule.origin() {
                return false;
            }
            let rule_path = rule.path().trim_end_matches('/');
            page.path() == rule_path
                || page
                    .path()
                    .strip_prefix(rule_path)
                    .is_some_and(|suffix| suffix.starts_with('/'))
        }),
        _ => false,
    }
}

impl Storage {
    pub(crate) fn focus_website_allowed(&self, url: &str, now: i64) -> Result<bool, String> {
        let Ok(page) = web_url(url, false) else {
            return Ok(false);
        };
        let exact = exact_page(page.clone()).ok();
        let connection = self.connection()?;
        let mut statement = connection
            .prepare("SELECT target_kind,target FROM focus_whitelist
                      WHERE available_at<=?1 AND target_kind IN ('website','website-page','website-path')")
            .map_err(|error| error.to_string())?;
        let mut rows = statement
            .query(params![now])
            .map_err(|error| error.to_string())?;
        while let Some(row) = rows.next().map_err(|error| error.to_string())? {
            let kind: String = row.get(0).map_err(|error| error.to_string())?;
            let target: String = row.get(1).map_err(|error| error.to_string())?;
            if rule_matches(&kind, &target, &page, exact.as_deref()) {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matches(kind: &str, target: &str, page: &str) -> bool {
        let target = normalized_web_rule(kind, target).unwrap();
        let page = web_url(page, false).unwrap();
        let exact = exact_page(page.clone()).ok();
        rule_matches(kind, &target, &page, exact.as_deref())
    }

    #[test]
    fn page_rule_ignores_tracking_but_distinguishes_video_and_spa_route() {
        let target = "https://video.example/watch?v=123&utm_source=test#/lesson/1";
        assert!(matches(
            "website-page",
            target,
            "https://video.example/watch?v=123&fbclid=456#/lesson/1"
        ));
        assert!(!matches(
            "website-page",
            target,
            "https://video.example/watch?v=124#/lesson/1"
        ));
        assert!(!matches(
            "website-page",
            target,
            "https://video.example/watch?v=123#/lesson/2"
        ));
        assert!(normalized_web_rule(
            "website-page",
            "https://account.example/?access_token=private"
        )
        .is_err());
        assert!(normalized_web_rule(
            "website-page",
            "https://account.example/#access_token=private"
        )
        .is_err());
    }

    #[test]
    fn path_rule_uses_same_origin_and_whole_path_segments() {
        let target = "https://learn.example:8443/course/12/?utm_source=test";
        assert!(matches(
            "website-path",
            target,
            "https://learn.example:8443/course/12"
        ));
        assert!(matches(
            "website-path",
            target,
            "https://learn.example:8443/course/12/lesson?item=2"
        ));
        assert!(!matches(
            "website-path",
            target,
            "https://learn.example:8443/course/123"
        ));
        assert!(!matches(
            "website-path",
            target,
            "https://learn.example/course/12/lesson"
        ));
        assert!(!matches(
            "website-path",
            target,
            "https://sub.learn.example:8443/course/12/lesson"
        ));
    }

    #[test]
    fn host_rule_uses_a_domain_boundary_and_rejects_credentials_and_wildcards() {
        assert!(matches(
            "website",
            "https://LEARN.example./course",
            "https://sub.learn.example/video"
        ));
        assert!(!matches(
            "website",
            "learn.example",
            "https://notlearn.example/video"
        ));
        assert!(!matches(
            "website",
            "learn.example",
            "https://learn.example.evil.test/video"
        ));
        assert!(normalized_web_rule("website", "https://user:pass@learn.example").is_err());
        assert!(normalized_web_rule("website", "*.learn.example").is_err());
        assert!(normalized_web_rule("website", "file:///study.pdf").is_err());
    }
}
