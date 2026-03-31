const defaultApiUrl = 'https://sandbox.api.mailtrap.io/api/send/4485608';
const defaultFromEmail = 'hello@example.com';
const defaultFromName = 'NNPTUD C3';
const defaultMinIntervalMs = 1200;
const defaultMaxRetries = 5;

let lastSentTime = 0;

function getConfig() {
  return {
    apiUrl: String(process.env.MAILTRAP_API_URL || defaultApiUrl).trim(),
    apiToken: String(process.env.MAILTRAP_API_TOKEN || '').trim(),
    fromEmail: String(process.env.MAILTRAP_FROM_EMAIL || defaultFromEmail).trim(),
    fromName: String(process.env.MAILTRAP_FROM_NAME || defaultFromName).trim(),
    minIntervalMs: Number(process.env.MAILTRAP_MIN_INTERVAL_MS || defaultMinIntervalMs),
    maxRetries: Number(process.env.MAILTRAP_MAX_RETRIES || defaultMaxRetries),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitBeforeSend(minIntervalMs) {
  const now = Date.now();
  const waitTime = lastSentTime + minIntervalMs - now;

  if (waitTime > 0) {
    await sleep(waitTime);
  }

  lastSentTime = Date.now();
}

function assertMailtrapConfigured() {
  const config = getConfig();

  if (!config.apiToken) {
    const error = new Error('Missing MAILTRAP_API_TOKEN');
    error.status = 500;
    throw error;
  }
}

async function sendNewUserPasswordEmail(userInfo) {
  const config = getConfig();
  assertMailtrapConfigured();

  for (let attempt = 1; attempt <= config.maxRetries + 1; attempt += 1) {
    await waitBeforeSend(config.minIntervalMs);

    const response = await fetch(config.apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: {
          email: config.fromEmail,
          name: config.fromName,
        },
        to: [{ email: userInfo.email }],
        subject: 'Thong tin tai khoan NNPTUD-C3',
        text: [
          `Xin chao ${userInfo.username},`,
          '',
          'Tai khoan cua ban da duoc tao thanh cong.',
          `Username: ${userInfo.username}`,
          `Password: ${userInfo.password}`,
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

    const errorText = await response.text();

    if (response.status === 429 && attempt <= config.maxRetries) {
      const retryAfter = Number(response.headers.get('retry-after'));
      let waitTime = config.minIntervalMs * attempt;

      if (Number.isFinite(retryAfter) && retryAfter > 0) {
        waitTime = retryAfter * 1000;
      }

      await sleep(waitTime);
      continue;
    }

    const error = new Error(
      `Mailtrap request failed with status ${response.status}${errorText ? `: ${errorText}` : ''}`
    );
    error.status = response.status === 429 ? 429 : 502;
    throw error;
  }
}

module.exports = { assertMailtrapConfigured, sendNewUserPasswordEmail };
