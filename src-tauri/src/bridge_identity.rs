//! Pure endpoint binding. No process, filesystem, network, or platform operations.
#[derive(Clone, Debug)]
pub(crate) struct BridgeEndpoint {
    pub(crate) port: u16,
    pub(crate) token: String,
    pub(crate) pid: u64,
    pub(crate) owner_id: String,
}
impl BridgeEndpoint {
    pub(crate) fn new(port: Option<u64>, token: Option<&str>, pid: Option<u64>, state_owner: Option<&str>, expected_owner: &str) -> Result<Self, &'static str> {
        if expected_owner.is_empty() || state_owner != Some(expected_owner) {
            return Err("Agent Bridge ownership changed; request was not submitted");
        }
        let port = port.filter(|p| *p > 0 && *p <= u16::MAX as u64).ok_or("Invalid Agent Bridge port")? as u16;
        let token = token.filter(|t| t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit())).ok_or("Invalid Agent Bridge token")?.to_owned();
        let pid = pid.filter(|p| *p > 0 && *p <= u32::MAX as u64).ok_or("Invalid Agent Bridge process identity")?;
        Ok(Self { port, token, pid, owner_id: expected_owner.to_owned() })
    }
    pub(crate) fn matches(&self, other: &Self) -> bool {
        self.port == other.port && self.token == other.token && self.pid == other.pid && self.owner_id == other.owner_id
    }
    pub(crate) fn owns_health(&self, pid: Option<u64>, owner: Option<&str>, status: Option<&str>) -> bool {
        pid == Some(self.pid) && owner == Some(self.owner_id.as_str()) && status == Some("ready")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const OWNER: &str = "native-launch-a";
    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    fn endpoint() -> BridgeEndpoint { BridgeEndpoint::new(Some(43127), Some(TOKEN), Some(42), Some(OWNER), OWNER).unwrap() }
    #[test]
    fn valid_binding_matches_its_clone_and_owned_health() {
        let a = endpoint(); assert!(a.matches(&a.clone())); assert!(a.owns_health(Some(42), Some(OWNER), Some("ready")));
    }
    #[test]
    fn missing_empty_or_different_owner_is_refused() {
        for owner in [None, Some(""), Some("another-launch")] { assert!(BridgeEndpoint::new(Some(43127), Some(TOKEN), Some(42), owner, OWNER).is_err()); }
        assert!(BridgeEndpoint::new(Some(43127), Some(TOKEN), Some(42), Some(""), "").is_err());
    }
    #[test]
    fn invalid_ports_and_pids_are_refused_without_truncation() {
        for port in [None, Some(0), Some(65536), Some(u64::MAX)] { assert!(BridgeEndpoint::new(port, Some(TOKEN), Some(42), Some(OWNER), OWNER).is_err()); }
        for pid in [None, Some(0), Some(u32::MAX as u64 + 1), Some(u64::MAX)] { assert!(BridgeEndpoint::new(Some(43127), Some(TOKEN), pid, Some(OWNER), OWNER).is_err()); }
    }
    #[test]
    fn missing_malformed_or_unicode_tokens_are_refused() {
        for token in [None, Some(""), Some("abc"), Some("                                                                "), Some("gggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg")] { assert!(BridgeEndpoint::new(Some(43127), token, Some(42), Some(OWNER), OWNER).is_err()); }
        assert!(BridgeEndpoint::new(Some(43127), Some(&"é".repeat(32)), Some(42), Some(OWNER), OWNER).is_err());
    }
    #[test]
    fn every_pinned_field_change_is_refused() {
        let a = endpoint();
        for b in [BridgeEndpoint { port: 43128, ..a.clone() }, BridgeEndpoint { pid: 43, ..a.clone() }, BridgeEndpoint { token: "f".repeat(64), ..a.clone() }, BridgeEndpoint { owner_id: "another-launch".into(), ..a.clone() }] { assert!(!a.matches(&b)); }
    }
    #[test]
    fn ready_health_does_not_authorize_missing_or_different_identity() {
        let a = endpoint();
        for pid in [None, Some(0), Some(43)] { assert!(!a.owns_health(pid, Some(OWNER), Some("ready"))); }
        for owner in [None, Some(""), Some("another-launch")] { assert!(!a.owns_health(Some(42), owner, Some("ready"))); }
        for status in [None, Some("error"), Some("stopping")] { assert!(!a.owns_health(Some(42), Some(OWNER), status)); }
    }
}
