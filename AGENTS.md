# Notes for the agent
- This is Windows PowerShell. Do not use ls, cat or other Linux commands.
- Node.js built-ins plus the three pinned @future-agi/omega-* packages already in package.json. Do not install anything else. Never install from the @omega scope.
- npm is allowed only for running scripts (npm test). Do not run npm install.
- Run tests with: node --test
- Keep code small and clean. SonarQube must pass on this repo.
- Never write a credential-looking literal in source or tests. Build test fixtures at runtime.
- Never print secret values. Redact evidence.
