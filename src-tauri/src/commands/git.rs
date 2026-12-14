use crate::error::{AppError, AppResult};
use crate::state::AppState;
use base64::Engine;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::env;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::process::Command;

const GIT_TIMEOUT: Duration = Duration::from_secs(20);
const GIT_NET_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_GIT_ERROR_CHARS: usize = 900;

/// Git writes fetch progress (including every new remote branch) to stderr,
/// even though only the final error is useful to someone in the app. Keep the
/// actionable tail and put a hard ceiling on what can reach a toast.
fn concise_git_error(stderr: &str) -> String {
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let actionable = lines
        .iter()
        .position(|line| line.starts_with("error:") || line.starts_with("fatal:"))
        .unwrap_or_else(|| lines.len().saturating_sub(6));
    let message = lines[actionable..].join("\n");

    if message.chars().count() <= MAX_GIT_ERROR_CHARS {
        message
    } else {
        let mut shortened: String = message.chars().take(MAX_GIT_ERROR_CHARS - 1).collect();
        shortened.push('…');
        shortened
    }
}

#[cfg(test)]
mod git_error_tests {
    use super::{concise_git_error, MAX_GIT_ERROR_CHARS};

    #[test]
    fn drops_fetch_progress_before_the_actionable_error() {
        let stderr = r#"
From github.com:calcom/cal
 * [new branch] jack/eng-6895-discover-city -> origin/jack/eng-6895-discover-city
   abc123..def456 main -> origin/main
error: Your local changes to the following files would be overwritten by merge:
        package.json
Please commit your changes or stash them before you merge.
Aborting
"#;

        assert_eq!(
            concise_git_error(stderr),
            "error: Your local changes to the following files would be overwritten by merge:\npackage.json\nPlease commit your changes or stash them before you merge.\nAborting"
        );
    }

    #[test]
    fn caps_unstructured_git_output() {
        let output = "x".repeat(MAX_GIT_ERROR_CHARS + 200);
        let concise = concise_git_error(&output);

        assert_eq!(concise.chars().count(), MAX_GIT_ERROR_CHARS);
        assert!(concise.ends_with('…'));
    }
}

/// Run `git -C <path> <args...>` with a timeout and return trimmed stdout.
/// Shells out to the system `git` (same approach as the AI CLIs) — no extra
/// plugin/capability.
async fn run_git(path: &str, args: &[&str], timeout: Duration) -> AppResult<String> {
    let stdout = run_git_stdout(path, args, timeout).await?;
    Ok(String::from_utf8_lossy(&stdout).trim().to_string())
}

async fn run_git_stdout(path: &str, args: &[&str], timeout: Duration) -> AppResult<Vec<u8>> {
    let mut cmd = crate::commands::ai::cli_command("git");
    cmd.arg("-C").arg(path).kill_on_drop(true);
    for a in args {
        cmd.arg(a);
    }
    let out = tokio::time::timeout(timeout, cmd.output())
        .await
        .map_err(|_| AppError::Other("git timed out".into()))?
        .map_err(|e| AppError::Other(format!("failed to spawn git: {e}")))?;
    if !out.status.success() {
        let stderr = concise_git_error(&String::from_utf8_lossy(&out.stderr));
        return Err(AppError::Other(format!(
            "git {} failed: {}",
            args.join(" "),
            if stderr.is_empty() {
                "unknown error"
            } else {
                &stderr
            }
        )));
    }
    Ok(out.stdout)
}

/// `git` with the standard (short) timeout, for local operations.
pub(crate) async fn git(path: &str, args: &[&str]) -> AppResult<String> {
    run_git(path, args, GIT_TIMEOUT).await
}

#[derive(Serialize)]
pub struct RepoInfo {
    pub remote_url: Option<String>,
    pub current_branch: String,
    pub dirty: bool,
}

#[cfg(test)]
mod repo_info_tests {
    use super::RepoInfo;

    #[test]
    fn serializes_with_the_frontend_contract() {
        let value = serde_json::to_value(RepoInfo {
            remote_url: Some("git@github.com:calcom/cal.git".into()),
            current_branch: "main".into(),
            dirty: false,
        })
        .expect("RepoInfo should serialize");

        assert_eq!(value["remote_url"], "git@github.com:calcom/cal.git");
        assert_eq!(value["current_branch"], "main");
        assert!(value.get("remoteUrl").is_none());
        assert!(value.get("currentBranch").is_none());
    }
}

/// Inspect a local git work tree: origin remote, current branch, dirty flag.
/// Errors if `path` is not inside a git repository.
#[tauri::command]
pub async fn git_repo_info(path: String) -> AppResult<RepoInfo> {
    git(&path, &["rev-parse", "--is-inside-work-tree"]).await?;
    let remote_url = git(&path, &["remote", "get-url", "origin"]).await.ok();
    let current_branch = git(&path, &["branch", "--show-current"])
        .await
        .unwrap_or_default();
    let dirty = !git(&path, &["status", "--porcelain"])
        .await
        .unwrap_or_default()
        .is_empty();
    Ok(RepoInfo {
        remote_url,
        current_branch,
        dirty,
    })
}

const CLONE_TIMEOUT: Duration = Duration::from_secs(600);

/// Clone `url` into `parent_dir/<repo-name>` and return the new path. Lets the
/// user pull a repo into the workspace from inside the app.
#[tauri::command]
pub async fn git_clone(url: String, parent_dir: String) -> AppResult<String> {
    let trimmed = url.trim().trim_end_matches('/').trim_end_matches(".git");
    let name = trimmed.rsplit(['/', ':']).next().unwrap_or("");
    if name.is_empty() {
        return Err(AppError::Other(
            "could not derive a repo name from the URL".into(),
        ));
    }
    let dest = std::path::Path::new(&parent_dir).join(name);
    if dest.exists() {
        return Err(AppError::Other(format!(
            "{} already exists",
            dest.display()
        )));
    }
    let dest_str = dest.to_string_lossy().to_string();
    let out = tokio::time::timeout(
        CLONE_TIMEOUT,
        crate::commands::ai::cli_command("git")
            .arg("clone")
            .arg(url.trim())
            .arg(&dest_str)
            .output(),
    )
    .await
    .map_err(|_| AppError::Other("git clone timed out".into()))?
    .map_err(|e| AppError::Other(format!("failed to spawn git: {e}")))?;
    if !out.status.success() {
        return Err(AppError::Other(format!(
            "git clone failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(dest_str)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub is_dir: bool,
}

/// List a directory's entries (dirs first, `.git` hidden) for the code browser.
#[tauri::command]
pub async fn list_dir(path: String) -> AppResult<Vec<DirEntry>> {
    let rd = std::fs::read_dir(&path).map_err(|e| AppError::Other(format!("read_dir: {e}")))?;
    let mut out: Vec<DirEntry> = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        out.push(DirEntry { name, is_dir });
    }
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

const MAX_FILE_BYTES: u64 = 2_000_000;

/// Read a UTF-8 text file for the code viewer. Rejects large or binary files.
#[tauri::command]
pub async fn read_file(path: String) -> AppResult<String> {
    let meta = std::fs::metadata(&path).map_err(|e| AppError::Other(format!("stat: {e}")))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(AppError::Other("file too large to preview".into()));
    }
    let bytes = std::fs::read(&path).map_err(|e| AppError::Other(format!("read: {e}")))?;
    if bytes.iter().take(8000).any(|&b| b == 0) {
        return Err(AppError::Other("binary file".into()));
    }
    String::from_utf8(bytes).map_err(|_| AppError::Other("file is not valid UTF-8".into()))
}

const MAX_IMAGE_BYTES: u64 = 16_000_000;

/// Read a small image file and return it as a `data:<mime>;base64,…` URL the UI
/// can drop straight into an `<img src>`. The text `read_file` rejects these
/// (null bytes) — this is the image-preview path. MIME is inferred from the
/// extension; unknown types fall back to octet-stream.
#[tauri::command]
pub async fn read_file_data_url(path: String) -> AppResult<String> {
    let meta = std::fs::metadata(&path).map_err(|e| AppError::Other(format!("stat: {e}")))?;
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(AppError::Other("image too large to preview".into()));
    }
    let mime = match std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("bmp") => "image/bmp",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        _ => "application/octet-stream",
    };
    let bytes = std::fs::read(&path).map_err(|e| AppError::Other(format!("read: {e}")))?;
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branches {
    pub current: String,
    pub all: Vec<String>,
}

/// Local branches + the current one, for the branch switcher.
#[tauri::command]
pub async fn git_branches(path: String) -> AppResult<Branches> {
    let current = git(&path, &["branch", "--show-current"])
        .await
        .unwrap_or_default();
    let out = git(&path, &["branch", "--format=%(refname:short)"]).await?;
    let all = out
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect();
    Ok(Branches { current, all })
}

/// Switch the working tree to `branch`.
#[tauri::command]
pub async fn git_checkout(path: String, branch: String) -> AppResult<()> {
    git(&path, &["checkout", &branch]).await?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub branch: Option<String>,
}

/// Linked worktrees (`git worktree list --porcelain`).
#[tauri::command]
pub async fn git_worktrees(path: String) -> AppResult<Vec<Worktree>> {
    let out = git(&path, &["worktree", "list", "--porcelain"]).await?;
    let mut wts: Vec<Worktree> = Vec::new();
    let mut cur: Option<Worktree> = None;
    for line in out.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            if let Some(w) = cur.take() {
                wts.push(w);
            }
            cur = Some(Worktree {
                path: p.to_string(),
                branch: None,
            });
        } else if let Some(b) = line.strip_prefix("branch ") {
            if let Some(w) = cur.as_mut() {
                w.branch = Some(b.trim_start_matches("refs/heads/").to_string());
            }
        }
    }
    if let Some(w) = cur.take() {
        wts.push(w);
    }
    Ok(wts)
}

/// Create (or recover) a persistent isolated worktree for an agent-owned
/// branch. The user's checkout is never switched or required to be clean.
#[tauri::command]
pub async fn git_create_worktree(path: String, branch: String) -> AppResult<String> {
    git(&path, &["check-ref-format", "--branch", &branch]).await?;

    if let Some(existing) = git_worktrees(path.clone())
        .await?
        .into_iter()
        .find(|worktree| worktree.branch.as_deref() == Some(branch.as_str()))
    {
        return Ok(existing.path);
    }

    let root = git(&path, &["rev-parse", "--show-toplevel"]).await?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    root.hash(&mut hasher);
    let repository = std::path::Path::new(&root)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("repository")
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' {
                character
            } else {
                '-'
            }
        })
        .collect::<String>();
    let branch_dir = branch
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' {
                character
            } else {
                '-'
            }
        })
        .collect::<String>();
    let destination = std::env::temp_dir()
        .join("reviewly-worktrees")
        .join(format!("{repository}-{:x}", hasher.finish()))
        .join(branch_dir);
    if destination.exists() {
        return Err(AppError::Other(format!(
            "the worktree destination already exists: {}",
            destination.display()
        )));
    }
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| AppError::Other(format!("create worktree folder: {error}")))?;
    }
    let destination_string = destination.to_string_lossy().to_string();
    let branch_ref = format!("refs/heads/{branch}");
    let branch_exists = git(&path, &["show-ref", "--verify", "--quiet", &branch_ref])
        .await
        .is_ok();
    if branch_exists {
        git(&path, &["worktree", "add", &destination_string, &branch]).await?;
    } else {
        git(
            &path,
            &[
                "worktree",
                "add",
                "-b",
                &branch,
                &destination_string,
                "HEAD",
            ],
        )
        .await?;
    }
    Ok(destination_string)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeLabResult {
    pub clean: bool,
    pub base: String,
    pub applied: Vec<u64>,
    pub conflicts: Vec<String>,
    pub changed_files: Vec<String>,
    pub duration_ms: u128,
}

/// Prove a proposed merge set in a disposable detached worktree. The user's
/// checkout, index and branches are never changed; fetched PR objects remain in
/// the repository's object store, while the worktree and its commits are removed.
#[tauri::command]
pub async fn git_merge_lab(path: String, prs: Vec<u64>) -> AppResult<MergeLabResult> {
    if prs.is_empty() || prs.len() > 8 {
        return Err(AppError::Other(
            "select between 1 and 8 pull requests".into(),
        ));
    }
    if prs.iter().copied().collect::<HashSet<_>>().len() != prs.len() {
        return Err(AppError::Other(
            "duplicate pull request in merge set".into(),
        ));
    }
    git(&path, &["rev-parse", "--is-inside-work-tree"]).await?;
    let started = std::time::Instant::now();
    let base = git(&path, &["rev-parse", "HEAD"]).await?;
    let mut heads: Vec<(u64, String)> = Vec::with_capacity(prs.len());
    for number in &prs {
        let pull_ref = format!("pull/{number}/head");
        run_git(
            &path,
            &["fetch", "--quiet", "origin", &pull_ref],
            GIT_NET_TIMEOUT,
        )
        .await?;
        heads.push((*number, git(&path, &["rev-parse", "FETCH_HEAD"]).await?));
    }

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let temp = env::temp_dir().join(format!("reviewly-merge-lab-{}-{nonce}", std::process::id()));
    let temp_string = temp.to_string_lossy().to_string();
    git(
        &path,
        &[
            "worktree",
            "add",
            "--quiet",
            "--detach",
            &temp_string,
            &base,
        ],
    )
    .await?;

    let mut applied = Vec::new();
    let mut conflicts = Vec::new();
    let mut unexpected: Option<AppError> = None;
    for (number, head) in &heads {
        let merge = git(
            &temp_string,
            &[
                "-c",
                "user.name=Reviewly Merge Lab",
                "-c",
                "user.email=merge-lab@reviewly.local",
                "merge",
                "--no-edit",
                "--no-ff",
                head,
            ],
        )
        .await;
        match merge {
            Ok(_) => applied.push(*number),
            Err(error) => {
                conflicts = git(&temp_string, &["diff", "--name-only", "--diff-filter=U"])
                    .await
                    .unwrap_or_default()
                    .lines()
                    .map(str::trim)
                    .filter(|line| !line.is_empty())
                    .map(String::from)
                    .collect();
                let _ = git(&temp_string, &["merge", "--abort"]).await;
                if conflicts.is_empty() {
                    unexpected = Some(error);
                }
                break;
            }
        }
    }
    let changed_files = git(
        &temp_string,
        &["diff", "--name-only", &format!("{base}..HEAD")],
    )
    .await
    .unwrap_or_default()
    .lines()
    .map(str::trim)
    .filter(|line| !line.is_empty())
    .map(String::from)
    .collect();
    let _ = git(&path, &["worktree", "remove", "--force", &temp_string]).await;
    let _ = std::fs::remove_dir_all(&temp);
    if let Some(error) = unexpected {
        return Err(error);
    }

    Ok(MergeLabResult {
        clean: conflicts.is_empty() && applied.len() == prs.len(),
        base,
        applied,
        conflicts,
        changed_files,
        duration_ms: started.elapsed().as_millis(),
    })
}

/// Run `gh` inside a repo dir (it handles GitHub auth/credentials).
async fn gh(path: &str, args: &[&str]) -> AppResult<String> {
    let mut cmd = crate::commands::ai::cli_command("gh");
    cmd.current_dir(path);
    for a in args {
        cmd.arg(a);
    }
    let out = tokio::time::timeout(Duration::from_secs(120), cmd.output())
        .await
        .map_err(|_| AppError::Other("gh timed out".into()))?
        .map_err(|e| AppError::Other(format!("failed to spawn gh: {e}")))?;
    if !out.status.success() {
        return Err(AppError::Other(format!(
            "gh {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Push the current branch and open a PR. Returns the PR URL `gh` prints.
#[tauri::command]
pub async fn gh_pr_create(
    path: String,
    title: String,
    body: String,
    base: Option<String>,
) -> AppResult<String> {
    let branch = git(&path, &["branch", "--show-current"]).await?;
    if branch.is_empty() {
        return Err(AppError::Other("not on a branch".into()));
    }
    git(&path, &["push", "-u", "origin", &branch]).await?;
    let mut args: Vec<&str> = vec![
        "pr", "create", "--head", &branch, "--title", &title, "--body", &body,
    ];
    if let Some(b) = base.as_deref() {
        args.push("--base");
        args.push(b);
    }
    gh(&path, &args).await
}

/// Let the AI implement a Dependabot security fix end-to-end: branch off HEAD,
/// run Claude (edit + shell) in the clone to bump the dependency / update the
/// lockfile / build + test / fix fallout, commit, push, and open a DRAFT PR.
/// Returns the PR URL. The clone path is the user's own local repo. This is the
/// worker; the UI calls `gh_dependabot_ai_fix_bg` so the long job survives
/// navigation.
async fn run_dependabot_ai_fix(
    path: String,
    package: String,
    fixed_version: String,
    manifest_path: Option<String>,
    advisory: String,
    base: Option<String>,
) -> AppResult<String> {
    let safe = |s: &str| -> String {
        s.chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                    c
                } else {
                    '-'
                }
            })
            .collect()
    };
    // Refuse on a dirty tree — `git add -A` below would otherwise sweep the
    // user's uncommitted work into the fix commit (and push it).
    if !git(&path, &["status", "--porcelain"])
        .await?
        .trim()
        .is_empty()
    {
        return Err(AppError::Other(
            "Your working tree has uncommitted changes — commit or stash them first, then retry."
                .into(),
        ));
    }
    let branch = format!("reviewly/fix-{}-{}", safe(&package), safe(&fixed_version));
    // Branch off the chosen base (freshly fetched), so retries start clean from
    // the base instead of stacking on a previous attempt's branch.
    let base_branch = base.as_deref().filter(|b| !b.is_empty()).unwrap_or("HEAD");
    if base_branch == "HEAD" {
        git(&path, &["checkout", "-B", &branch]).await?;
    } else {
        git_net(&path, &["fetch", "origin", base_branch]).await?;
        let from = format!("origin/{base_branch}");
        git(&path, &["checkout", "-B", &branch, &from]).await?;
    }

    let manifest_clause = match manifest_path.as_deref() {
        Some(m) if !m.is_empty() => format!(" (manifest: {m})"),
        _ => String::new(),
    };
    let prompt = format!(
        "A Dependabot security alert reports a vulnerability in the \"{package}\" dependency{manifest_clause}.\n\
         Advisory: {advisory}\n\n\
         Upgrade \"{package}\" to version {fixed_version} (or the nearest version that resolves the advisory), \
         update the dependency manifest and the lockfile, then run the project's install, build and test commands \
         to verify nothing broke and fix any fallout you introduce. Make NO unrelated changes. \
         Do not create a git branch or commit — just leave the fix applied in the working tree."
    );
    let summary = crate::commands::ai::apply_with_claude(&prompt, &path).await?;

    if git(&path, &["status", "--porcelain"])
        .await?
        .trim()
        .is_empty()
    {
        return Err(AppError::Other(
            "The AI didn't change any files — nothing to open a PR for.".into(),
        ));
    }
    git(&path, &["add", "-A"]).await?;
    let commit_msg = format!(
        "fix(deps): bump {package} to {fixed_version}\n\nResolves a Dependabot security advisory."
    );
    git(&path, &["commit", "-m", &commit_msg]).await?;
    // Force-with-lease so a retry cleanly updates our own bot branch (the
    // earlier non-fast-forward reject). Fetch the ref first so the lease has a
    // baseline; ignore the error when the branch doesn't exist remotely yet.
    let _ = git_net(&path, &["fetch", "origin", &branch]).await;
    git_net(
        &path,
        &["push", "--force-with-lease", "-u", "origin", &branch],
    )
    .await?;

    // A retry just force-updated the branch — if a PR already exists for it,
    // return that (now-updated) PR rather than failing on "already exists".
    if let Ok(existing) = gh(
        &path,
        &["pr", "view", &branch, "--json", "url", "--jq", ".url"],
    )
    .await
    {
        let url = existing.trim();
        if url.starts_with("http") {
            return Ok(url.to_string());
        }
    }
    let title = format!("fix(deps): bump {package} to {fixed_version}");
    let body = format!(
        "Automated security fix opened by Reviewly (AI).\n\n**Advisory:** {advisory}\n\n**What the agent did:**\n\n{summary}"
    );
    let mut args: Vec<&str> = vec![
        "pr", "create", "--draft", "--head", &branch, "--title", &title, "--body", &body,
    ];
    if base_branch != "HEAD" {
        args.push("--base");
        args.push(base_branch);
    }
    gh(&path, &args).await
}

/// List the repo's branches (from the local clone's remote-tracking refs) plus
/// the default branch — to let the user pick what the AI fix should branch off.
#[derive(Serialize)]
pub struct BranchList {
    default: String,
    branches: Vec<String>,
}

#[tauri::command]
pub async fn gh_list_branches(path: String) -> AppResult<BranchList> {
    let raw = git(
        &path,
        &[
            "for-each-ref",
            "--format=%(refname:short)",
            "refs/remotes/origin",
        ],
    )
    .await?;
    let mut branches: Vec<String> = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.ends_with("/HEAD"))
        .map(|l| l.strip_prefix("origin/").unwrap_or(l).to_string())
        .collect();
    branches.sort();
    branches.dedup();
    let default = git(
        &path,
        &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    )
    .await
    .ok()
    .map(|s| {
        let s = s.trim();
        s.strip_prefix("origin/").unwrap_or(s).to_string()
    })
    .filter(|s| !s.is_empty())
    .or_else(|| {
        ["main", "master", "develop"]
            .into_iter()
            .find(|c| branches.iter().any(|b| b == c))
            .map(String::from)
    })
    .or_else(|| branches.first().cloned())
    .unwrap_or_else(|| "main".to_string());
    Ok(BranchList { default, branches })
}

/// Run a Dependabot AI fix in the BACKGROUND, keyed by `key` (`repo#number`).
/// Returns immediately; the result lands via a `dependabot:done` event
/// `{ key, ok, url|error, package }`. The work runs in a Rust task, so it
/// survives navigating away or refreshing the webview.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn gh_dependabot_ai_fix_bg(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    path: String,
    package: String,
    fixed_version: String,
    manifest_path: Option<String>,
    advisory: String,
    base: Option<String>,
) -> AppResult<()> {
    // Reject before scheduling the worker so the UI never announces that a fix
    // started when the clone cannot safely be used. Keep the worker check too:
    // the tree may still change in the small window between here and execution.
    if !git(&path, &["status", "--porcelain"])
        .await?
        .trim()
        .is_empty()
    {
        return Err(AppError::Other(
            "Your working tree has uncommitted changes — review, commit, or stash them before running the fix."
                .into(),
        ));
    }
    {
        let mut set = state.dependabot_inflight.lock().unwrap();
        if set.contains(&key) {
            return Ok(()); // already fixing this alert — don't double-spawn
        }
        set.insert(key.clone());
    }
    let inflight = state.dependabot_inflight.clone();
    let tasks = state.dependabot_tasks.clone();
    let task_key = key.clone();
    let pkg = package.clone();
    let clone_path = path.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let result =
            run_dependabot_ai_fix(path, package, fixed_version, manifest_path, advisory, base)
                .await;
        if let Ok(mut s) = inflight.lock() {
            s.remove(&task_key);
        }
        if let Ok(mut t) = tasks.lock() {
            t.remove(&task_key);
        }
        let payload = match result {
            Ok(url) => serde_json::json!({
                "key": task_key, "ok": true, "url": url, "package": pkg, "path": clone_path,
            }),
            Err(e) => serde_json::json!({
                "key": task_key, "ok": false, "error": e.to_string(), "package": pkg, "path": clone_path,
            }),
        };
        let _ = app.emit("dependabot:done", payload);
    });
    if let Ok(mut t) = state.dependabot_tasks.lock() {
        t.insert(key, handle);
    }
    Ok(())
}

/// Alert keys whose Dependabot AI fix is currently running in the background.
#[tauri::command]
pub fn dependabot_inflight(state: State<'_, AppState>) -> Vec<String> {
    state
        .dependabot_inflight
        .lock()
        .map(|s| s.iter().cloned().collect())
        .unwrap_or_default()
}

/// Check out an existing PR into the local clone (`gh pr checkout <n>`).
#[tauri::command]
pub async fn gh_pr_checkout(path: String, number: u64) -> AppResult<()> {
    gh(&path, &["pr", "checkout", &number.to_string()]).await?;
    Ok(())
}

/// Check out a PR for local Auto-fix after protecting existing local work.
#[tauri::command]
pub async fn gh_prepare_pr_autofix(path: String, number: u64) -> AppResult<()> {
    let dirty = git(&path, &["status", "--porcelain"]).await?;
    if !dirty.is_empty() {
        return Err(AppError::Other(
            "Review or stash the existing local changes before running Auto-fix.".into(),
        ));
    }
    gh(&path, &["pr", "checkout", &number.to_string()]).await?;
    Ok(())
}

#[tauri::command]
pub async fn git_unmerged_files(path: String) -> AppResult<Vec<String>> {
    Ok(git(&path, &["diff", "--name-only", "--diff-filter=U"])
        .await?
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect())
}

#[tauri::command]
pub async fn git_abort_merge(path: String) -> AppResult<()> {
    git(&path, &["merge", "--abort"]).await?;
    Ok(())
}

/// `git` with a network-friendly (long) timeout, for push/pull/fetch.
async fn git_net(path: &str, args: &[&str]) -> AppResult<String> {
    run_git(path, args, GIT_NET_TIMEOUT).await
}

#[derive(Serialize)]
pub struct FileChange {
    pub path: String,
    pub status: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkingTree {
    pub branch: String,
    pub upstream: bool,
    pub ahead: u32,
    pub behind: u32,
    pub staged: Vec<FileChange>,
    pub unstaged: Vec<FileChange>,
}

fn parse_count(rest: &str, key: &str) -> u32 {
    rest.find(key)
        .and_then(|i| rest[i + key.len()..].split([',', ']']).next())
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0)
}

/// Working-tree status: current branch, ahead/behind, and the staged +
/// unstaged file changes (the GitHub-Desktop "Changes" screen).
#[tauri::command]
pub async fn git_status(path: String) -> AppResult<WorkingTree> {
    let out = git(&path, &["status", "--porcelain=v1", "-b"]).await?;
    let mut wt = WorkingTree {
        branch: String::new(),
        upstream: false,
        ahead: 0,
        behind: 0,
        staged: Vec::new(),
        unstaged: Vec::new(),
    };
    for line in out.lines() {
        if let Some(rest) = line.strip_prefix("## ") {
            let head = rest.split_whitespace().next().unwrap_or("");
            match head.split_once("...") {
                Some((b, _)) => {
                    wt.branch = b.to_string();
                    wt.upstream = true;
                }
                None => wt.branch = head.to_string(),
            }
            wt.ahead = parse_count(rest, "ahead ");
            wt.behind = parse_count(rest, "behind ");
            continue;
        }
        if line.len() < 4 {
            continue;
        }
        let x = &line[0..1];
        let y = &line[1..2];
        let mut p = line[3..].to_string();
        if let Some((_, new)) = p.split_once(" -> ") {
            p = new.to_string();
        }
        if x != " " && x != "?" {
            wt.staged.push(FileChange {
                path: p.clone(),
                status: x.to_string(),
            });
        }
        if y != " " {
            let status = if x == "?" {
                "?".to_string()
            } else {
                y.to_string()
            };
            wt.unstaged.push(FileChange { path: p, status });
        }
    }
    Ok(wt)
}

#[tauri::command]
pub async fn git_stage(path: String, file: Option<String>) -> AppResult<()> {
    match file {
        Some(f) => git(&path, &["add", "--", &f]).await?,
        None => git(&path, &["add", "-A"]).await?,
    };
    Ok(())
}

#[tauri::command]
pub async fn git_unstage(path: String, file: Option<String>) -> AppResult<()> {
    match file {
        Some(f) => git(&path, &["restore", "--staged", "--", &f]).await?,
        None => git(&path, &["reset"]).await?,
    };
    Ok(())
}

/// Unified diff for one file (staged or working-tree).
#[tauri::command]
pub async fn git_diff_file(path: String, file: String, staged: bool) -> AppResult<String> {
    let mut args = vec!["diff"];
    if staged {
        args.push("--cached");
    }
    args.push("--");
    args.push(&file);
    git(&path, &args).await
}

/// The full staged diff — fed to the AI for a commit-message draft.
#[tauri::command]
pub async fn git_staged_diff(path: String) -> AppResult<String> {
    git(&path, &["diff", "--cached"]).await
}

#[tauri::command]
pub async fn git_commit(path: String, message: String, amend: Option<bool>) -> AppResult<()> {
    if message.trim().is_empty() {
        return Err(AppError::Other("empty commit message".into()));
    }
    if amend.unwrap_or(false) {
        git(&path, &["commit", "--amend", "-m", &message]).await?;
    } else {
        git(&path, &["commit", "-m", &message]).await?;
    }
    Ok(())
}

/// Discard a file's changes — reset it to HEAD (tracked) or delete it
/// (untracked). The GitHub-Desktop "Discard changes" action; irreversible,
/// so it's deliberately per-file.
#[tauri::command]
pub async fn git_discard(path: String, file: String, untracked: bool) -> AppResult<()> {
    if untracked {
        git(&path, &["clean", "-fd", "--", &file]).await?;
    } else {
        git(
            &path,
            &[
                "restore",
                "--source=HEAD",
                "--staged",
                "--worktree",
                "--",
                &file,
            ],
        )
        .await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn git_create_branch(path: String, name: String) -> AppResult<()> {
    git(&path, &["checkout", "-b", &name]).await?;
    Ok(())
}

/// Delete a local branch (`-d`, or `-D` to force an unmerged one).
#[tauri::command]
pub async fn git_delete_branch(path: String, name: String, force: Option<bool>) -> AppResult<()> {
    let flag = if force.unwrap_or(false) { "-D" } else { "-d" };
    git(&path, &["branch", flag, &name]).await?;
    Ok(())
}

const MAX_SHOW_BYTES: usize = 1_500_000;

/// The full unified diff of a single commit (`git show`), for the history view.
/// The commit header is suppressed (`--format=`) so the body parses as a plain
/// patch; pathologically huge commits are truncated.
#[tauri::command]
pub async fn git_show(path: String, hash: String) -> AppResult<String> {
    let out = git(&path, &["show", "--no-color", "--format=", &hash]).await?;
    if out.len() > MAX_SHOW_BYTES {
        return Ok(out.chars().take(MAX_SHOW_BYTES).collect());
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct Commit {
    pub hash: String,
    pub short: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

/// Recent commit history (newest first). Fields are unit-separated (\x1f).
#[tauri::command]
pub async fn git_log(path: String, limit: Option<u32>) -> AppResult<Vec<Commit>> {
    let n = limit.unwrap_or(50).to_string();
    let out = git(
        &path,
        &[
            "log",
            "--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s",
            "-n",
            &n,
        ],
    )
    .await?;
    let mut commits = Vec::new();
    for line in out.lines() {
        let parts: Vec<&str> = line.split('\u{1f}').collect();
        if parts.len() == 5 {
            commits.push(Commit {
                hash: parts[0].to_string(),
                short: parts[1].to_string(),
                author: parts[2].to_string(),
                date: parts[3].to_string(),
                subject: parts[4].to_string(),
            });
        }
    }
    Ok(commits)
}

#[tauri::command]
pub async fn git_fetch(path: String) -> AppResult<()> {
    git_net(&path, &["fetch", "--prune"]).await?;
    Ok(())
}

#[tauri::command]
pub async fn git_pull(path: String) -> AppResult<()> {
    // `--quiet` suppresses the potentially enormous list of fetched refs. Any
    // actual failure still reaches `run_git`, where it is reduced to its useful
    // error lines.
    git_net(&path, &["pull", "--ff-only", "--quiet"]).await?;
    Ok(())
}

#[tauri::command]
pub async fn git_push(path: String) -> AppResult<()> {
    // Set upstream on first push of a new branch.
    let branch = git(&path, &["branch", "--show-current"]).await?;
    if branch.is_empty() {
        return Err(AppError::Other("detached HEAD — nothing to push".into()));
    }
    git_net(&path, &["push", "-u", "origin", &branch]).await?;
    Ok(())
}

/// All tracked files, repo-relative — feeds the ⌘P fuzzy file finder.
#[tauri::command]
pub async fn git_ls_files(path: String) -> AppResult<Vec<String>> {
    let out = git(&path, &["ls-files"]).await?;
    Ok(out.lines().map(|s| s.to_string()).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepHit {
    pub file: String,
    pub line: u32,
    pub text: String,
}

/// Literal, case-insensitive content search across tracked files (`git grep`).
/// Returns up to `limit` hits; empty query or no matches yields an empty list.
#[tauri::command]
pub async fn git_grep(path: String, query: String, limit: Option<u32>) -> AppResult<Vec<GrepHit>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    // `git grep` exits non-zero when there are no matches — treat that as empty.
    let out = git(
        &path,
        &["grep", "-n", "-I", "-F", "-i", "--no-color", "-e", q],
    )
    .await
    .unwrap_or_default();
    let cap = limit.unwrap_or(200) as usize;
    let mut hits = Vec::new();
    for line in out.lines() {
        let mut it = line.splitn(3, ':');
        if let (Some(f), Some(l), Some(t)) = (it.next(), it.next(), it.next()) {
            if let Ok(ln) = l.parse::<u32>() {
                hits.push(GrepHit {
                    file: f.to_string(),
                    line: ln,
                    text: t.chars().take(300).collect(),
                });
                if hits.len() >= cap {
                    break;
                }
            }
        }
    }
    Ok(hits)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileActivity {
    pub path: String,
    pub last_short: String,
    pub last_author: String,
    /// Last commit time, unix seconds.
    pub last_time: i64,
    pub last_subject: String,
    /// Number of commits touching this file inside the window (churn).
    pub churn: u32,
}

/// Per-file recent activity inside a time window: the last commit that touched
/// each file plus its churn (commit count). One bounded `git log` walk; files
/// untouched in the window simply don't appear (they read as "quiet"/stale).
#[tauri::command]
pub async fn git_file_activity(
    path: String,
    since_days: Option<u32>,
) -> AppResult<Vec<FileActivity>> {
    let since = format!("--since={} days ago", since_days.unwrap_or(90));
    // \x01 marks a commit header line; fields within it are \x1f-separated.
    // File paths follow on their own lines until the next header.
    let out = run_git(
        &path,
        &[
            "log",
            &since,
            "--no-renames",
            "--name-only",
            "--pretty=format:%x01%H%x1f%an%x1f%at%x1f%s",
        ],
        Duration::from_secs(60),
    )
    .await?;

    let mut map: HashMap<String, FileActivity> = HashMap::new();
    let mut cur_short = String::new();
    let mut cur_author = String::new();
    let mut cur_time: i64 = 0;
    let mut cur_subject = String::new();

    for line in out.lines() {
        if let Some(header) = line.strip_prefix('\u{1}') {
            let mut f = header.split('\u{1f}');
            let hash = f.next().unwrap_or("");
            cur_short = hash.chars().take(7).collect();
            cur_author = f.next().unwrap_or("").to_string();
            cur_time = f.next().unwrap_or("0").parse().unwrap_or(0);
            cur_subject = f.next().unwrap_or("").to_string();
            continue;
        }
        if line.is_empty() {
            continue;
        }
        // A file path touched by the current commit (newest first).
        map.entry(line.to_string())
            .and_modify(|a| a.churn += 1)
            .or_insert_with(|| FileActivity {
                path: line.to_string(),
                last_short: cur_short.clone(),
                last_author: cur_author.clone(),
                last_time: cur_time,
                last_subject: cur_subject.clone(),
                churn: 1,
            });
    }
    Ok(map.into_values().collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NumstatChange {
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchChanges {
    /// The base ref the diff was computed against, if one was found.
    pub base: Option<String>,
    pub files: Vec<NumstatChange>,
}

/// Files changed on the current branch versus its merge-base with the default
/// branch — powers the "changed vs base" tint with +/- counts. Best-effort:
/// returns an empty set (base: None) when no base ref can be resolved.
#[tauri::command]
pub async fn git_branch_changes(path: String) -> AppResult<BranchChanges> {
    let mut base = String::new();
    for cand in [
        "origin/HEAD",
        "origin/main",
        "origin/master",
        "main",
        "master",
    ] {
        if let Ok(b) = git(&path, &["merge-base", "HEAD", cand]).await {
            if !b.is_empty() {
                base = b;
                break;
            }
        }
    }
    if base.is_empty() {
        return Ok(BranchChanges {
            base: None,
            files: Vec::new(),
        });
    }
    let range = format!("{base}..HEAD");
    let out = git(&path, &["diff", "--numstat", "--no-color", &range])
        .await
        .unwrap_or_default();
    let mut files = Vec::new();
    for line in out.lines() {
        let mut it = line.split('\t');
        if let (Some(a), Some(d), Some(p)) = (it.next(), it.next(), it.next()) {
            files.push(NumstatChange {
                path: p.to_string(),
                additions: a.parse().unwrap_or(0),
                deletions: d.parse().unwrap_or(0),
            });
        }
    }
    Ok(BranchChanges {
        base: Some(base),
        files,
    })
}

#[derive(Clone, Copy)]
struct EditorCandidate {
    id: &'static str,
    label: &'static str,
    apps: &'static [&'static str],
    commands: &'static [&'static str],
    aliases: &'static [&'static str],
    default_candidate: bool,
}

const EDITOR_CANDIDATES: &[EditorCandidate] = &[
    EditorCandidate {
        id: "cursor",
        label: "Cursor",
        apps: &["Cursor"],
        commands: &["cursor"],
        aliases: &["cursor"],
        default_candidate: true,
    },
    EditorCandidate {
        id: "zed",
        label: "Zed",
        apps: &["Zed"],
        commands: &["zed"],
        aliases: &["zed"],
        default_candidate: true,
    },
    EditorCandidate {
        id: "finder",
        label: "Finder",
        apps: &["Finder"],
        commands: &[],
        aliases: &["finder"],
        default_candidate: false,
    },
    EditorCandidate {
        id: "terminal",
        label: "Terminal",
        apps: &["Terminal"],
        commands: &[],
        aliases: &["terminal"],
        default_candidate: false,
    },
    EditorCandidate {
        id: "ghostty",
        label: "Ghostty",
        apps: &["Ghostty"],
        commands: &["ghostty"],
        aliases: &["ghostty"],
        default_candidate: false,
    },
    EditorCandidate {
        id: "xcode",
        label: "Xcode",
        apps: &["Xcode"],
        commands: &["xed"],
        aliases: &["xcode", "xed"],
        default_candidate: true,
    },
    EditorCandidate {
        id: "code",
        label: "VS Code",
        apps: &["Visual Studio Code", "Code"],
        commands: &["code"],
        aliases: &["code", "vscode", "visual studio code"],
        default_candidate: true,
    },
    EditorCandidate {
        id: "windsurf",
        label: "Windsurf",
        apps: &["Windsurf"],
        commands: &["windsurf"],
        aliases: &["windsurf"],
        default_candidate: true,
    },
    EditorCandidate {
        id: "sublime",
        label: "Sublime Text",
        apps: &["Sublime Text"],
        commands: &["subl", "sublime"],
        aliases: &["subl", "sublime", "sublime text"],
        default_candidate: true,
    },
    EditorCandidate {
        id: "webstorm",
        label: "WebStorm",
        apps: &["WebStorm"],
        commands: &["webstorm"],
        aliases: &["webstorm"],
        default_candidate: true,
    },
    EditorCandidate {
        id: "intellij",
        label: "IntelliJ IDEA",
        apps: &["IntelliJ IDEA"],
        commands: &["idea", "intellij"],
        aliases: &["idea", "intellij", "intellij idea"],
        default_candidate: true,
    },
];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEditorTarget {
    pub id: String,
    pub label: String,
    pub app_name: Option<String>,
    pub command: Option<String>,
    pub icon_data_url: Option<String>,
    pub is_default: bool,
    pub source: Option<String>,
}

async fn command_available(bin: &str) -> bool {
    crate::commands::ai::cli_command("which")
        .arg(bin)
        .output()
        .await
        .map(|out| out.status.success())
        .unwrap_or(false)
}

async fn app_available(app: &str) -> bool {
    cfg!(target_os = "macos")
        && (app_path(app).is_some()
            || Command::new("open")
                .arg("-Ra")
                .arg(app)
                .output()
                .await
                .map(|out| out.status.success())
                .unwrap_or(false))
}

fn app_path(app: &str) -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let home = env::var("HOME").ok();
    let mut roots = vec![
        PathBuf::from("/Applications"),
        PathBuf::from("/System/Applications"),
        PathBuf::from("/System/Applications/Utilities"),
        PathBuf::from("/System/Library/CoreServices"),
    ];
    if let Some(home) = home {
        roots.push(PathBuf::from(home).join("Applications"));
    }
    for root in roots {
        let path = root.join(format!("{app}.app"));
        if path.exists() {
            return Some(path);
        }
    }
    None
}

async fn plist_icon_name(app: &Path) -> Option<String> {
    let info = app.join("Contents/Info.plist");
    Command::new("/usr/libexec/PlistBuddy")
        .arg("-c")
        .arg("Print :CFBundleIconFile")
        .arg(info)
        .output()
        .await
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|name| !name.is_empty())
}

async fn app_icon_data_url(app_name: Option<&str>) -> Option<String> {
    let app = app_name.and_then(app_path)?;
    let resources = app.join("Contents/Resources");
    let icon_name = plist_icon_name(&app).await.unwrap_or_default();
    let icon_file = if icon_name.is_empty() {
        None
    } else {
        let name = if icon_name.ends_with(".icns") {
            icon_name
        } else {
            format!("{icon_name}.icns")
        };
        Some(resources.join(name))
    };
    let icon_path = icon_file.filter(|path| path.exists()).or_else(|| {
        std::fs::read_dir(resources)
            .ok()?
            .flatten()
            .map(|e| e.path())
            .find(|path| {
                path.extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("icns"))
            })
    })?;

    let out_path = env::temp_dir().join(format!(
        "reviewly-editor-icon-{}-{}.png",
        std::process::id(),
        app.file_stem()?.to_string_lossy().replace(' ', "-")
    ));
    let out = Command::new("sips")
        .arg("-Z")
        .arg("64")
        .arg("-s")
        .arg("format")
        .arg("png")
        .arg(&icon_path)
        .arg("--out")
        .arg(&out_path)
        .output()
        .await
        .ok()
        .filter(|out| out.status.success())?;
    drop(out);

    let bytes = std::fs::read(&out_path).ok()?;
    let _ = std::fs::remove_file(out_path);
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

fn editor_key(raw: &str) -> String {
    let first = raw
        .trim()
        .trim_matches(['"', '\''])
        .split_whitespace()
        .next()
        .unwrap_or("");
    let basename = first.rsplit('/').next().unwrap_or(first);
    basename.trim_end_matches(".app").to_lowercase()
}

fn candidate_matches(c: EditorCandidate, key: &str) -> bool {
    c.aliases.contains(&key)
        || c.commands.contains(&key)
        || c.apps.iter().any(|app| app.to_lowercase() == key)
}

fn process_env_editor() -> Option<(String, String)> {
    env::var("EDITOR")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(|v| ("EDITOR".to_string(), v))
        .or_else(|| {
            env::var("VISUAL")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .map(|v| ("VISUAL".to_string(), v))
        })
}

fn parse_shell_editor_output(out: &[u8]) -> Option<(String, String)> {
    let text = String::from_utf8_lossy(out);
    let mut editor = None;
    let mut visual = None;
    for line in text.lines() {
        if let Some(value) = line.strip_prefix("__REVIEWLY_EDITOR__") {
            if !value.trim().is_empty() {
                editor = Some(value.trim().to_string());
            }
        } else if let Some(value) = line.strip_prefix("__REVIEWLY_VISUAL__") {
            if !value.trim().is_empty() {
                visual = Some(value.trim().to_string());
            }
        }
    }
    editor
        .map(|v| ("EDITOR".to_string(), v))
        .or_else(|| visual.map(|v| ("VISUAL".to_string(), v)))
}

async fn shell_env_editor(interactive: bool) -> Option<(String, String)> {
    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let flag = if interactive { "-ic" } else { "-lc" };
    let script = "printf '__REVIEWLY_EDITOR__%s\n__REVIEWLY_VISUAL__%s\n' \"$EDITOR\" \"$VISUAL\"";
    Command::new(shell)
        .arg(flag)
        .arg(script)
        .output()
        .await
        .ok()
        .and_then(|out| parse_shell_editor_output(&out.stdout))
}

async fn env_editor() -> Option<(String, String)> {
    if let Some(choice) = process_env_editor() {
        return Some(choice);
    }
    if let Some(choice) = shell_env_editor(false).await {
        return Some(choice);
    }
    shell_env_editor(true).await
}

async fn target_for_candidate(c: EditorCandidate) -> Option<LocalEditorTarget> {
    let mut command = None;
    for cmd in c.commands {
        if command_available(cmd).await {
            command = Some((*cmd).to_string());
            break;
        }
    }

    let mut app_name = None;
    for app in c.apps {
        if app_available(app).await {
            app_name = Some((*app).to_string());
            break;
        }
    }

    if command.is_none() && app_name.is_none() {
        return None;
    }

    Some(LocalEditorTarget {
        id: c.id.to_string(),
        label: c.label.to_string(),
        icon_data_url: app_icon_data_url(app_name.as_deref()).await,
        app_name,
        command,
        is_default: false,
        source: None,
    })
}

#[tauri::command]
pub async fn local_editor_targets() -> AppResult<Vec<LocalEditorTarget>> {
    let mut targets = Vec::new();
    let env_choice = env_editor().await;
    let env_key = env_choice.as_ref().map(|(_, raw)| editor_key(raw));

    for c in EDITOR_CANDIDATES {
        if let Some(mut target) = target_for_candidate(*c).await {
            if env_key
                .as_deref()
                .is_some_and(|key| candidate_matches(*c, key))
            {
                target.is_default = true;
                target.source = env_choice.as_ref().map(|(name, _)| format!("${name}"));
            }
            targets.push(target);
        }
    }

    if let Some((name, raw)) = env_choice {
        let key = editor_key(&raw);
        let matched_known = EDITOR_CANDIDATES
            .iter()
            .any(|c| candidate_matches(*c, &key));
        let already_listed = targets
            .iter()
            .any(|t| t.command.as_deref() == Some(key.as_str()));
        if !matched_known && !already_listed && command_available(&key).await {
            targets.insert(
                0,
                LocalEditorTarget {
                    id: format!("env-{key}"),
                    label: key.clone(),
                    app_name: None,
                    command: Some(key),
                    icon_data_url: None,
                    is_default: true,
                    source: Some(format!("${name}")),
                },
            );
        }
    }

    if !targets.iter().any(|target| target.is_default) {
        let default_idx = targets
            .iter()
            .position(|target| {
                EDITOR_CANDIDATES
                    .iter()
                    .find(|c| c.id == target.id)
                    .is_some_and(|c| c.default_candidate)
            })
            .or(if targets.is_empty() { None } else { Some(0) });
        if let Some(idx) = default_idx {
            targets[idx].is_default = true;
            targets[idx].source = Some("installed".to_string());
        }
    }

    let mut seen = HashSet::new();
    targets.retain(|target| seen.insert(target.id.clone()));
    Ok(targets)
}

#[tauri::command]
pub async fn open_local_editor(path: String, target_id: String) -> AppResult<()> {
    let target = local_editor_targets()
        .await?
        .into_iter()
        .find(|target| target.id == target_id)
        .ok_or_else(|| AppError::Other("editor is not installed".into()))?;

    if let Some(cmd) = target.command {
        crate::commands::ai::cli_command(&cmd)
            .arg(path)
            .spawn()
            .map_err(|e| AppError::Other(format!("failed to open editor: {e}")))?;
        return Ok(());
    }

    if let Some(app) = target.app_name {
        Command::new("open")
            .arg("-a")
            .arg(app)
            .arg(path)
            .spawn()
            .map_err(|e| AppError::Other(format!("failed to open editor: {e}")))?;
        return Ok(());
    }

    Err(AppError::Other("editor is not installed".into()))
}

#[derive(Debug, Clone, Serialize)]
pub struct BlameLine {
    pub line: u32,
    pub hash: String,
    pub short: String,
    pub author: String,
    /// Unix seconds.
    pub time: i64,
    pub summary: String,
}

/// Who last touched each of these lines of a file at `rev` (a sha or a ref),
/// from `git blame --line-porcelain`.
#[tauri::command]
pub async fn git_blame_lines(
    path: String,
    file: String,
    start: u32,
    end: u32,
    rev: Option<String>,
) -> AppResult<Vec<BlameLine>> {
    let range = format!("{},{}", start.max(1), end.max(start.max(1)));
    let mut args: Vec<&str> = vec!["blame", "--line-porcelain", "-L", &range];
    if let Some(r) = rev.as_deref() {
        args.push(r);
    }
    args.push("--");
    args.push(&file);
    let out = git(&path, &args).await?;
    let mut lines: Vec<BlameLine> = Vec::new();
    let mut cur: Option<BlameLine> = None;
    for raw in out.lines() {
        if let Some(content) = raw.strip_prefix('\t') {
            let _ = content;
            if let Some(b) = cur.take() {
                lines.push(b);
            }
            continue;
        }
        let mut parts = raw.splitn(2, ' ');
        let key = parts.next().unwrap_or("");
        let val = parts.next().unwrap_or("");
        if key.len() == 40 && key.chars().all(|c| c.is_ascii_hexdigit()) {
            // "<hash> <orig> <final> [count]"
            let final_line = val
                .split(' ')
                .nth(1)
                .and_then(|n| n.parse::<u32>().ok())
                .unwrap_or(0);
            cur = Some(BlameLine {
                line: final_line,
                hash: key.to_string(),
                short: key[..7].to_string(),
                author: String::new(),
                time: 0,
                summary: String::new(),
            });
            continue;
        }
        if let Some(b) = cur.as_mut() {
            match key {
                "author" => b.author = val.to_string(),
                "author-time" => b.time = val.parse().unwrap_or(0),
                "summary" => b.summary = val.to_string(),
                _ => {}
            }
        }
    }
    if let Some(b) = cur.take() {
        lines.push(b);
    }
    Ok(lines)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchReviewRefs {
    current: String,
    default_base: Option<String>,
    refs: Vec<String>,
    remotes: Vec<BranchReviewRemote>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BranchReviewRemote {
    name: String,
    url: String,
    push_url: String,
}

#[tauri::command]
pub async fn git_branch_review_refs(path: String) -> AppResult<BranchReviewRefs> {
    let current = git(&path, &["symbolic-ref", "--quiet", "HEAD"])
        .await
        .unwrap_or_default();
    let refs = git(
        &path,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(symref)",
            "refs/heads",
            "refs/remotes",
        ],
    )
    .await?
    .lines()
    .filter_map(|line| {
        let (name, target) = line.split_once('\t').unwrap_or((line, ""));
        target.is_empty().then(|| name.to_owned())
    })
    .collect::<Vec<_>>();
    let default_base = git(
        &path,
        &["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    )
    .await
    .ok()
    .filter(|name| refs.contains(name))
    .or_else(|| {
        ["refs/heads/main", "refs/heads/master", "refs/heads/trunk"]
            .into_iter()
            .find(|name| refs.iter().any(|r| r == name))
            .map(str::to_string)
    });
    let mut remotes = Vec::new();
    for name in git(&path, &["remote"]).await?.lines() {
        let Ok(url) = git(&path, &["remote", "get-url", "--", name]).await else {
            continue;
        };
        let push_url = git(&path, &["remote", "get-url", "--push", "--", name])
            .await
            .unwrap_or_else(|_| url.clone());
        remotes.push(BranchReviewRemote {
            name: name.to_owned(),
            url,
            push_url,
        });
    }
    Ok(BranchReviewRefs {
        current,
        default_base,
        refs,
        remotes,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchReview {
    head_sha: String,
    base_sha: String,
    merge_base: String,
    files: Vec<crate::clients::github::PullFile>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchReviewRevision {
    head_sha: String,
    base_sha: String,
}

fn is_commit_id(value: &str) -> bool {
    [40, 64].contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

async fn resolve_review_revision(path: &str, value: &str) -> AppResult<String> {
    if value.starts_with("refs/heads/") || value.starts_with("refs/remotes/") {
        git(path, &["check-ref-format", value]).await?;
    } else if !is_commit_id(value) {
        return Err(AppError::Other("Choose a branch ref or commit ID".into()));
    }
    git(
        path,
        &["rev-parse", "--verify", "--end-of-options", &format!("{value}^{{commit}}")],
    )
    .await
}

#[tauri::command]
pub async fn git_branch_review_revision(
    path: String,
    head: String,
    base: String,
) -> AppResult<BranchReviewRevision> {
    let (head_sha, base_sha) = tokio::try_join!(
        resolve_review_revision(&path, &head),
        resolve_review_revision(&path, &base)
    )?;
    Ok(BranchReviewRevision { head_sha, base_sha })
}

/// Update the selected origin-tracking refs without touching the working tree or local branches.
#[tauri::command]
pub async fn git_branch_review_fetch_origin(
    path: String,
    head: String,
    base: String,
) -> AppResult<()> {
    let mut refspecs = Vec::new();
    for selected in [&head, &base] {
        let Some(branch) = selected.strip_prefix("refs/remotes/origin/") else {
            continue;
        };
        if branch == "HEAD" {
            continue;
        }
        git(&path, &["check-ref-format", selected]).await?;
        let refspec = format!("+refs/heads/{branch}:{selected}");
        if !refspecs.contains(&refspec) {
            refspecs.push(refspec);
        }
    }
    if refspecs.is_empty() {
        return Ok(());
    }
    let mut args = vec![
        "-c",
        "credential.interactive=false",
        "-c",
        "core.askPass=",
        "fetch",
        "--quiet",
        "--atomic",
        "--no-tags",
        "--no-prune",
        "--no-recurse-submodules",
        "--no-auto-maintenance",
        "--no-write-fetch-head",
        "--refmap=",
        "--",
        "origin",
    ];
    args.extend(refspecs.iter().map(String::as_str));
    git(&path, &args).await?;
    Ok(())
}

#[tauri::command]
pub async fn git_branch_review(
    path: String,
    head: String,
    base: String,
) -> AppResult<BranchReview> {
    let BranchReviewRevision { head_sha, base_sha } =
        git_branch_review_revision(path.clone(), head, base).await?;
    let merge_base = git(&path, &["merge-base", &base_sha, &head_sha]).await?;
    let bytes = run_git_stdout(
        &path,
        &[
            "diff",
            "--raw",
            "--no-abbrev",
            "--numstat",
            "--patch",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            "--submodule=short",
            "--unified=3",
            "--output-indicator-new=+",
            "--output-indicator-old=-",
            "--output-indicator-context= ",
            "-z",
            &merge_base,
            &head_sha,
            "--",
        ],
        GIT_TIMEOUT,
    )
    .await?;
    let files = parse_branch_review_diff(&String::from_utf8_lossy(&bytes))?;
    Ok(BranchReview {
        head_sha,
        base_sha,
        merge_base,
        files,
    })
}

fn parse_branch_review_diff(output: &str) -> AppResult<Vec<crate::clients::github::PullFile>> {
    use crate::clients::github::PullFile;
    if output.is_empty() {
        return Ok(Vec::new());
    }
    // Git emits raw entries, then numstat, then a NUL separator and patches.
    // The three sections share the same order. NUL-delimited raw names preserve spaces and tabs.
    let bad_diff = || AppError::Other("Could not read the local comparison".into());
    let (metadata, patch_output) = output.split_once("\0\0").ok_or_else(bad_diff)?;
    let mut fields = metadata.split('\0').peekable();
    let mut files = Vec::new();
    while fields.peek().is_some_and(|field| field.starts_with(':')) {
        let (identity, status) = fields
            .next()
            .and_then(|entry| entry.rsplit_once(' '))
            .ok_or_else(bad_diff)?;
        let first_name = fields.next().ok_or_else(bad_diff)?.to_owned();
        let (filename, previous_filename) = if status.starts_with(['R', 'C']) {
            (
                fields.next().ok_or_else(bad_diff)?.to_owned(),
                Some(first_name),
            )
        } else {
            (first_name, None)
        };
        let status = match status.as_bytes()[0] {
            b'A' => "added",
            b'D' => "removed",
            b'R' => "renamed",
            b'C' => "copied",
            _ => "modified",
        };
        files.push(PullFile {
            filename,
            previous_filename,
            status: status.into(),
            sha: None,
            comparison_identity: Some(identity.to_owned()),
            additions: 0,
            deletions: 0,
            changes: 0,
            blob_url: None,
            raw_url: None,
            patch: None,
        });
    }
    let mut patches = patch_output.split("\ndiff --git ");
    for file in &mut files {
        let mut stat = fields.next().ok_or_else(bad_diff)?.splitn(3, '\t');
        file.additions = stat.next().ok_or_else(bad_diff)?.parse().unwrap_or(0);
        file.deletions = stat.next().ok_or_else(bad_diff)?.parse().unwrap_or(0);
        file.changes = file.additions + file.deletions;
        if stat.next().ok_or_else(bad_diff)?.is_empty() {
            fields.next().ok_or_else(bad_diff)?;
            fields.next().ok_or_else(bad_diff)?;
        }
        let patch = patches.next().ok_or_else(bad_diff)?;
        file.patch = patch
            .find("\n@@ ")
            .map(|start| patch[start + 1..].to_owned());
    }
    if fields.next().is_some() || patches.next().is_some() {
        return Err(bad_diff());
    }
    Ok(files)
}

#[tauri::command]
pub async fn git_branch_review_file(path: String, head: String, file: String) -> AppResult<String> {
    if !is_commit_id(&head) {
        return Err(AppError::Other("Expected a commit ID".into()));
    }
    let object = format!("{head}:{file}");
    let size = git(&path, &["cat-file", "-s", &object]).await?;
    if size.parse::<u64>().unwrap_or(u64::MAX) > MAX_FILE_BYTES {
        return Err(AppError::Other("This file is too large to expand".into()));
    }
    let bytes = run_git_stdout(&path, &["cat-file", "blob", &object], GIT_TIMEOUT).await?;
    if bytes.contains(&0) {
        return Err(AppError::Other("This file is binary".into()));
    }
    String::from_utf8(bytes).map_err(|_| AppError::Other("This file is not UTF-8".into()))
}

#[cfg(test)]
mod branch_review_tests {
    use super::*;

    #[tokio::test]
    async fn reviews_commits_without_switching_or_reading_the_working_tree() {
        let dir = std::env::temp_dir().join(format!(
            "reviewly-branch-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(dir.clone());
        let path = dir.to_str().unwrap();
        git(path, &["init", "-b", "main"]).await.unwrap();
        git(
            path,
            &["config", "user.email", "branch-review@example.test"],
        )
        .await
        .unwrap();
        git(path, &["config", "user.name", "Branch Review"])
            .await
            .unwrap();
        std::fs::write(dir.join("old name.txt"), "before\n1\n2\n3\n4\n5\n6\n7\n").unwrap();
        git(path, &["add", "."]).await.unwrap();
        git(path, &["commit", "-m", "Base"]).await.unwrap();
        let merge_base = git(path, &["rev-parse", "HEAD"]).await.unwrap();
        git(path, &["switch", "-c", "unpublished/topic"])
            .await
            .unwrap();
        git(path, &["mv", "old name.txt", "new name.txt"])
            .await
            .unwrap();
        std::fs::write(dir.join("new name.txt"), "after  \n1\n2\n3\n4\n5\n6\n7\n").unwrap();
        std::fs::write(dir.join("binary"), b"a\0b").unwrap();
        git(path, &["add", "."]).await.unwrap();
        git(path, &["commit", "-m", "Topic"]).await.unwrap();
        git(path, &["switch", "main"]).await.unwrap();
        std::fs::write(dir.join("main-only"), "main\n").unwrap();
        git(path, &["add", "."]).await.unwrap();
        git(path, &["commit", "-m", "Main"]).await.unwrap();
        std::fs::write(dir.join("old name.txt"), "dirty\n").unwrap();

        let comparison = git_branch_review(
            path.into(),
            "refs/heads/unpublished/topic".into(),
            "refs/heads/main".into(),
        )
        .await
        .unwrap();
        assert_eq!(comparison.merge_base, merge_base);
        assert_ne!(comparison.base_sha, merge_base);
        assert_eq!(comparison.files.len(), 2);
        assert_eq!(comparison.files[0].filename, "binary");
        assert_eq!(comparison.files[0].patch, None);
        let identity = comparison.files[0].comparison_identity.as_deref().unwrap();
        let parts: Vec<_> = identity.split_whitespace().collect();
        assert_eq!(parts.len(), 4);
        assert!(is_commit_id(parts[2]) && is_commit_id(parts[3]));
        assert_ne!(parts[2], parts[3]);
        let moved = &comparison.files[1];
        assert_eq!(moved.status, "renamed");
        assert_eq!(moved.previous_filename.as_deref(), Some("old name.txt"));
        assert!(moved.patch.as_deref().unwrap().contains("+after  \n"));
        let blob = git_branch_review_file(path.into(), comparison.head_sha.clone(), moved.filename.clone())
            .await
            .unwrap();
        assert!(blob.starts_with("after  \n"));
        assert!(blob.ends_with('\n'));
        assert_eq!(
            git(path, &["branch", "--show-current"]).await.unwrap(),
            "main"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("old name.txt")).unwrap(),
            "dirty\n"
        );
        git(
            path,
            &["update-ref", "refs/heads/unpublished/topic", &merge_base],
        )
        .await
        .unwrap();
        let live = git_branch_review_revision(
            path.into(),
            "refs/heads/unpublished/topic".into(),
            "refs/heads/main".into(),
        )
        .await
        .unwrap();
        assert_eq!(live.head_sha, merge_base);
        assert_ne!(live.head_sha, comparison.head_sha);
        assert_eq!(live.base_sha, comparison.base_sha);
        let saved = git_branch_review(path.into(), comparison.head_sha, comparison.base_sha)
            .await
            .unwrap();
        assert_eq!(saved.files[1].patch, moved.patch);
        assert!(
            git_branch_review(path.into(), "--help".into(), "refs/heads/main".into())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn refreshes_only_origin_refs_selected_for_review() {
        let dir = std::env::temp_dir().join(format!(
            "reviewly-origin-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let result = check_origin_review_fetch(&dir).await;
        std::fs::remove_dir_all(&dir).unwrap();
        result.unwrap();
    }

    async fn check_origin_review_fetch(dir: &Path) -> AppResult<()> {
        let path = dir.to_str().unwrap();
        let remote_dir = dir.join("origin.git");
        let remote = remote_dir.to_str().unwrap();
        git(path, &["init", "-b", "main"]).await?;
        git(path, &["init", "--bare", remote]).await?;
        git(
            path,
            &["config", "user.email", "branch-review@example.test"],
        )
        .await?;
        git(path, &["config", "user.name", "Branch Review"]).await?;
        git(path, &["remote", "add", "origin", remote]).await?;
        git(path, &["commit", "--allow-empty", "-m", "Original"]).await?;
        let before = git(path, &["rev-parse", "HEAD"]).await?;
        git(path, &["push", "origin", "HEAD:main", "HEAD:unrelated"]).await?;
        git(
            path,
            &["commit", "--allow-empty", "-m", "New origin commits"],
        )
        .await?;
        let after = git(path, &["rev-parse", "HEAD"]).await?;
        git(
            path,
            &[
                "push",
                "origin",
                "HEAD:main",
                "HEAD:unrelated",
                "HEAD:research/topic",
            ],
        )
        .await?;
        let unfetched = "refs/remotes/origin/research/topic";
        git(path, &["update-ref", "-d", unfetched]).await?;
        for name in ["main", "unrelated"] {
            git(
                path,
                &[
                    "update-ref",
                    &format!("refs/remotes/origin/{name}"),
                    &before,
                ],
            )
            .await?;
        }
        git(path, &["update-ref", "refs/heads/main", &before]).await?;
        std::fs::write(dir.join(".git/FETCH_HEAD"), "existing fetch log\n").unwrap();
        std::fs::write(dir.join("work-in-progress"), "keep this file\n").unwrap();

        let refs_before = git_branch_review_refs(path.into()).await?;
        assert!(!refs_before.refs.iter().any(|r| r == unfetched));
        git_branch_review_fetch_origin(path.into(), unfetched.into(), String::new()).await?;
        let refs_after = git_branch_review_refs(path.into()).await?;
        assert!(refs_after.refs.iter().any(|r| r == unfetched));
        assert_eq!(git(path, &["rev-parse", unfetched]).await?, after);
        assert_eq!(
            git(path, &["rev-parse", "refs/remotes/origin/main"]).await?,
            before
        );

        git_branch_review_fetch_origin(
            path.into(),
            "refs/heads/main".into(),
            "refs/remotes/origin/main".into(),
        )
        .await?;
        assert_eq!(
            git(path, &["rev-parse", "refs/remotes/origin/main"]).await?,
            after
        );
        assert_eq!(
            git(path, &["rev-parse", "refs/remotes/origin/unrelated"]).await?,
            before
        );
        assert_eq!(git(path, &["rev-parse", "HEAD"]).await?, before);
        assert_eq!(
            std::fs::read_to_string(dir.join(".git/FETCH_HEAD")).unwrap(),
            "existing fetch log\n"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("work-in-progress")).unwrap(),
            "keep this file\n"
        );
        Ok(())
    }
}
