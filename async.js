function abortError(reason) {
  if (reason instanceof Error && reason.name !== "AbortError") return reason;
  const error = new Error(typeof reason === "string" ? reason : "Үйлдлийг цуцаллаа.");
  error.name = "AbortError";
  return error;
}

function timeoutError() {
  const error = new Error("Хүсэлтийн хугацаа дууслаа.");
  error.name = "TimeoutError";
  return error;
}

function validateDelay(milliseconds, label) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) {
    throw new RangeError(`${label} 0 буюу түүнээс их finite тоо байх ёстой.`);
  }
}

export function sleep(milliseconds, { signal } = {}) {
  validateDelay(milliseconds, "Хүлээх хугацаа");
  if (signal?.aborted) return Promise.reject(abortError(signal.reason));

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      callback(value);
    };
    const timer = setTimeout(() => finish(resolve), milliseconds);
    const onAbort = () => finish(reject, abortError(signal.reason));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function withTimeout(promise, milliseconds, { signal } = {}) {
  validateDelay(milliseconds, "Хугацааны хязгаар");
  if (signal?.aborted) return Promise.reject(abortError(signal.reason));

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback) => (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      callback(value);
    };
    const resolveOnce = finish(resolve);
    const rejectOnce = finish(reject);
    const timer = setTimeout(() => rejectOnce(timeoutError()), milliseconds);
    function onAbort() {
      rejectOnce(abortError(signal.reason));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(resolveOnce, rejectOnce);
  });
}

export async function retry(operation, {
  retries = 2,
  delay = 0,
  shouldRetry = () => true,
  signal
} = {}) {
  if (typeof operation !== "function") throw new TypeError("operation функц байх ёстой.");
  if (!Number.isInteger(retries) || retries < 0) {
    throw new RangeError("retries 0 буюу түүнээс их бүхэл тоо байх ёстой.");
  }
  if (typeof shouldRetry !== "function") throw new TypeError("shouldRetry функц байх ёстой.");

  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw abortError(signal.reason);
    try {
      return await operation(attempt);
    } catch (error) {
      if (attempt >= retries || !shouldRetry(error, attempt)) throw error;
      const wait = typeof delay === "function" ? delay(attempt, error) : delay;
      await sleep(wait, { signal });
    }
  }
}

export async function checkOne(number, {
  api,
  timeoutMs = 1_200,
  signal
} = {}) {
  const ticket = String(number ?? "").trim();
  if (!/^\d{6}$/.test(ticket)) {
    return { number: ticket, status: "invalid", result: null, message: "6 оронтой тоо оруулна уу." };
  }
  if (typeof api !== "function") {
    return { number: ticket, status: "error", result: null, message: "Шалгах сервер тохируулаагүй байна." };
  }
  if (signal?.aborted) {
    return { number: ticket, status: "aborted", result: null, message: "Үйлдлийг цуцаллаа." };
  }

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", abortFromCaller, { once: true });

  try {
    const request = Promise.resolve().then(() => api(ticket, { signal: controller.signal }));
    const result = await withTimeout(request, timeoutMs, { signal });
    return { number: ticket, status: "checked", result, message: "" };
  } catch (error) {
    controller.abort();
    if (error?.name === "TimeoutError") {
      return { number: ticket, status: "timeout", result: null, message: error.message };
    }
    if (signal?.aborted || error?.name === "AbortError") {
      return { number: ticket, status: "aborted", result: null, message: error.message };
    }
    return {
      number: ticket,
      status: "error",
      result: null,
      message: error instanceof Error ? error.message : String(error)
    };
  } finally {
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

export async function mapLimit(values, limit, mapper) {
  if (!Array.isArray(values)) throw new TypeError("values массив байх ёстой.");
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError("limit 1 буюу түүнээс их бүхэл тоо байх ёстой.");
  }
  if (typeof mapper !== "function") throw new TypeError("mapper функц байх ёстой.");
  const results = new Array(values.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(values[index], index, values);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results;
}

export function checkMany(numbers, {
  limit = 3,
  api,
  timeoutMs = 1_200,
  signal
} = {}) {
  return mapLimit(numbers, limit, (number) => checkOne(number, { api, timeoutMs, signal }));
}
