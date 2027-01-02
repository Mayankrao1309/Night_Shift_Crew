function makeFetchStubForVerify({ github = {}, sonarStatusByCall = [] } = {}) {
  let sonarCall = 0;
  const stub = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);

    // Gate polling endpoints.
    if (url.includes('/api/qualitygates/project_status')) {
      const status = sonarStatusByCall[sonarCall] !== undefined ? sonarStatusByCall[sonarCall] : undefined;
      sonarCall++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          projectStatus: {
            status,
            conditions: (status === 'ERROR')
              ? [
                  { metricKey: 'coverage', status: 'ERROR' },
                  { metricKey: 'dup', status: 'OK' },
                ]
              : [],
          },
        }),
      };
    }

    // PR create.
    if (url.endsWith('/pulls') && init && init.method === 'POST') {
      if (github.createStatus) {
        if (github.createStatus === 422) {
          return { ok: false, status: 422, json: async () => ({}) };
        }
        return { ok: false, status: github.createStatus, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ number: 7 }),
      };
    }

    // PR lookup on 422.
    if (url.includes('/pulls?head=')) {
      return {
        ok: true,
        status: 200,
        json: async () => ([{ number: 9 }]),
      };
    }

    throw new Error(`unexpected fetch: ${url}`);
  };

  return stub;
}

function makeFetchStubForForcePush({ sonarStatusByCall = ['OK'] } = {}) {
  let sonarCall = 0;
  return async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);

    if (url.includes('/api/qualitygates/project_status')) {
      const status = sonarStatusByCall[sonarCall] !== undefined ? sonarStatusByCall[sonarCall] : undefined;
      sonarCall++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          projectStatus: {
            status,
            conditions: (status === 'ERROR')
              ? [
                  { metricKey: 'coverage', status: 'ERROR' },
                  { metricKey: 'dup', status: 'OK' },
                ]
              : [],
          },
        }),
      };
    }

    // PR create.
    if (url.endsWith('/pulls') && init && init.method === 'POST') {
      return { ok: true, status: 201, json: async () => ({ number: 7 }) };
    }

    throw new Error(`unexpected fetch: ${url}`);
  };
}

function makeSleepStub() {
  const calls = [];
  const sleep = async (ms) => {
    calls.push(ms);
    return;
  };
  sleep.calls = calls;
  return sleep;
}

function makeSleepStubNoReturn() {
  const calls = [];
  const sleep = async (ms) => {
    calls.push(ms);
  };
  sleep.calls = calls;
  return sleep;
}

module.exports = {
  makeFetchStubForVerify,
  makeFetchStubForForcePush,
  makeSleepStub,
  makeSleepStubNoReturn,
};
