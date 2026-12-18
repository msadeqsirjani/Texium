//! Collections are supplied by the installed distribution. Pin the dependency
//! closure recorded by TeX Live, including nested collections and binary records.
use super::repository::Repository;
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize, PartialEq, Eq)]
pub(super) struct Collection {
    pub platform: String,
    pub revisions: BTreeMap<String, u64>,
}

impl Collection {
    pub fn snapshot(repo: &Repository, name: &str, platform: &str) -> Result<Self> {
        ensure!(
            repo.collections.contains_key(name),
            "collection {name} is not installed"
        );
        let mut revisions = BTreeMap::new();
        let mut pending = BTreeSet::from([name.to_owned()]);
        while let Some(member) = pending.pop_first() {
            if revisions.contains_key(&member) {
                continue;
            }
            ensure!(
                super::valid_name(&member),
                "invalid collection member {member}"
            );
            let entry = repo
                .collections
                .get(&member)
                .or_else(|| repo.entries.get(&member))
                .with_context(|| format!("{name} requires missing installed component {member}"))?;
            ensure!(entry.revision > 0, "missing revision for {member}");
            if repo.collections.contains_key(&member) {
                ensure!(!entry.dependencies.is_empty(), "empty collection {member}");
            }
            if entry.needs_binary {
                let key = format!("{member}.{platform}");
                repo.binary(&key)?;
                pending.insert(key);
            }
            pending.extend(entry.dependencies.iter().cloned());
            revisions.insert(member, entry.revision);
        }
        Ok(Self {
            platform: platform.to_owned(),
            revisions,
        })
    }
}
