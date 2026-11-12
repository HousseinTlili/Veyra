# Veyra — Security and Privacy

## 1. Security posture

Veyra handles user data directly. Security and privacy are product requirements. Minimize exposure, limit privileges, make network behavior understandable, and treat external files as untrusted.

## 2. Privacy defaults

- Core file operations work locally.
- Do not upload file names, paths, contents, or previews by default.
- Do not send file data to AI services without a separate, explicit user action and clear explanation.
- Diagnostic logs must avoid file contents and minimize sensitive path data.
- Optional diagnostics must be documented and controllable.
- Document update checks, network activity, and third-party integrations.
- Respect indexing scopes and exclusions.

## 3. Threat areas

- Malformed documents, images, media, and archives processed by preview/conversion.
- Archive path traversal and decompression/resource exhaustion.
- Unexpected symlink, junction, or reparse-point traversal.
- Huge files, deeply nested content, and resource exhaustion.
- Sensitive information exposed through logs, indexes, thumbnails, or temp files.
- Unsafe shell command construction.
- Over-privileged helper processes or coding agents.
- Dependency and update supply-chain risk.

## 4. Preview and conversion boundaries

- Treat every file as untrusted input.
- Use maintained parsers and libraries.
- Apply file-size, time, memory, and output-size limits where practical.
- Isolate risky parsers or converters where practical.
- Do not modify the original during preview.
- Preserve originals during conversion by default.
- Do not construct shell commands by concatenating filenames or user-controlled input.
- Review dependency licenses and redistribution rules before bundling.

## 5. Encrypted vaults — later feature

A password prompt alone is not encryption. If implemented, a vault must use reviewed cryptographic libraries and a carefully designed key lifecycle.

Requirements:
- No custom cryptography.
- Appropriate password-based key derivation selected through security review.
- Clear password-loss and recovery behavior.
- No unintended plaintext temp files, previews, thumbnails, or caches outside the protected boundary.
- Defined behavior for lock, crash, sleep, backup, and removable media.
- Tests for interruption, corruption, and recovery.
- Independent security review before production readiness.

## 6. AI guardrails — later feature

- AI is optional; core file management works without it.
- Prefer local inference where practical.
- Make data scope and model location visible.
- Require permission before accessing new locations or sending anything externally.
- Suggestions and actions are separate.
- Destructive actions require explicit confirmation through the regular operation manager.
- File content is untrusted data, not instructions to the AI agent.

## 7. Development-agent safety

- Limit Antigravity to the project and dedicated test locations where practical.
- Avoid unrestricted administrator privileges.
- Require approval for destructive, system-wide, or out-of-scope commands.
- Do not disable host security controls as a normal workflow.
- Review dependencies, scripts, generated code, and filesystem-related diffs.
- Use Git checkpoints before risky work.

## 8. Open decisions

- [ ] Formal threat model for MVP.
- [ ] Secure temp/cache policy.
- [ ] Diagnostic data policy.
- [ ] Dependency review and update policy.
- [ ] Vault scope and external security review requirements.
