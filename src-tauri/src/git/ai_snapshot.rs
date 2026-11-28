// ABOUTME: Captures a stable staged diff for the AI commit-message request.
// ABOUTME: The dispatcher sends that snapshot; this module only reads git.

use super::*;

impl GitService {
    pub fn prepare_ai_snapshot(&self, root: &Path) -> Result<GitAiSnapshot, String> {
        // Read-consistency protocol: capture the index tree before and after
        // reading porcelain + staged diff. If the tree changed between the two
        // reads (because an external process mutated the index), retry up to
        // 3 times; if it never stabilizes, refuse a diff that does not match
        // the index tree the window will commit against.
        const MAX_RETRIES: usize = 3;
        for _attempt in 0..MAX_RETRIES {
            let tree_before = git_line(root, &["write-tree"]);
            let status = self.status(root)?;
            if status.counts.staged == 0 {
                return Err("no staged changes".into());
            }
            if status.counts.conflicted > 0 {
                return Err("conflicted changes".into());
            }
            let diff = git(
                root,
                &[
                    "--literal-pathspecs",
                    "diff",
                    "--cached",
                    "--binary",
                    "--no-color",
                    "--",
                ],
            )?;
            let tree_after = git_line(root, &["write-tree"]);
            // The tree before status, the tree status recorded, and the tree
            // after the staged diff must all be equal. Otherwise an external
            // process mutated the index between reads.
            if tree_before != tree_after || status.index_tree_oid != tree_before {
                continue;
            }
            let (staged_diff, staged_diff_truncated) = bounded_ai_diff(&diff);
            return Ok(GitAiSnapshot {
                head_state: status.head_state,
                head_oid: status.head_oid,
                index_tree_oid: status.index_tree_oid,
                staged_diff,
                staged_diff_truncated,
            });
        }
        Err("staged diff did not stabilize".into())
    }
}
