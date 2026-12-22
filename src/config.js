// Minimal configuration helper for the tirion “secrets lane”.
// The real values are expected to come from environment files.

function getSecretsConfig() {
  // Avoid printing secrets; return only which values are required.
  return {
    envExample: '.env.example',
    envFile: '.env',
  };
}

module.exports = {
  getSecretsConfig,
};
