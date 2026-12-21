# Notes for the agent
- This is Windows PowerShell. Do not use ls, cat or other Linux commands.
- Node.js built-in modules only for now. Do not run npm.
- Run tests with: node --test
- Keep code small and clean. SonarQube must pass on this repo.
- Never write a credential-looking literal in source or tests. Build test fixtures at runtime.
- Never print secret values. Redact evidence.
