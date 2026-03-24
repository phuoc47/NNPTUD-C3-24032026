const DEFAULT_MAILTRAP_API_URL = 'https://sandbox.api.mailtrap.io/api/send/4485608';
const DEFAULT_FROM_EMAIL = 'hello@example.com';
const DEFAULT_FROM_NAME = 'NNPTUD C3';
const DEFAULT_MIN_INTERVAL_MS = 1200;
const DEFAULT_MAX_RETRIES = 5;

let lastSendStartedAt = 0;

function getMailtrapConfig() {
  return {
    apiUrl: String(process.env.MAILTRAP_API_URL || DEFAULT_MAILTRAP_API_URL).trim(),
    apiToken: String(process.env.MAILTRAP_API_TOKEN || '').trim(),
    fromEmail: String(process.env.MAILTRAP_FROM_EMAIL || DEFAULT_FROM_EMAIL).trim(),
    fromName: String(process.env.MAILTRAP_FROM_NAME || DEFAULT_FROM_NAME).trim(),
    minIntervalMs: Number(process.env.MAILTRAP_MIN_INTERVAL_MS || DEFAULT_MIN_INTERVAL_MS),
    maxRetries: Number(process.env.MAILTRAP_MAX_RETRIES || DEFAULT_MAX_RETRIES),
  };
}

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function waitForSendSlot(minIntervalMs) {
  const now = Date.now();
  const waitTime = Math.max(0, lastSendStartedAt + minIntervalMs - now);

  if (waitTime > 0) {
    await sleep(waitTime);
  }

  lastSendStartedAt = Date.now();
}

function getRetryDelay(response, attempt, minIntervalMs) {
  const retryAfterHeader = response.headers.get('retry-after');
  const retryAfterSeconds = Number(retryAfterHeader);

  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return retryAfterSeconds * 1000;
  }

  return minIntervalMs * Math.max(1, attempt);
}

function assertMailtrapConfigured() {
  const { apiToken } = getMailtrapConfig();
  if (!apiToken) {
    const error = new Error('Missing MAILTRAP_API_TOKEN');
    error.status = 500;
    throw error;
  }
}

async function sendNewUserPasswordEmail({ email, username, password }) {
  const { apiUrl, apiToken, fromEmail, fromName, minIntervalMs, maxRetries } = getMailtrapConfig();
  assertMailtrapConfigured();

  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    await waitForSendSlot(minIntervalMs);

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: {
          email: fromEmail,
          name: fromName,
        },
        to: [{ email }],
        subject: 'Thong tin tai khoan NNPTUD-C3',
        text: [
          `Xin chao ${username},`,
          '',
          'Tai khoan cua ban da duoc tao thanh cong.',
          `Username: ${username}`,
          `Password: ${password}`,
          '',
          'Vui long doi mat khau sau khi dang nhap.',
        ].join('\n'),
        category: 'User Import',
      }),
    });

    if (response.ok) {
      try {
        return await response.json();
      } catch (error) {
        return null;
      }
    }

    const errorBody = await response.text();
    if (response.status === 429 && attempt <= maxRetries) {
      await sleep(getRetryDelay(response, attempt, minIntervalMs));
      continue;
    }

    const error = new Error(
      `Mailtrap request failed with status ${response.status}${errorBody ? `: ${errorBody}` : ''}`
    );
    error.status = response.status === 429 ? 429 : 502;
    throw error;
  }
}

module.exports = {
  assertMailtrapConfigured,
  sendNewUserPasswordEmail,
};
