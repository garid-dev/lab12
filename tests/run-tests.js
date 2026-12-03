import test from "node:test";
import assert from "node:assert/strict";
import { checkMany, checkOne, mapLimit, retry, sleep, withTimeout } from "../async.js";
import { createPageController, parseNumbers, setBusy, showResult } from "../app.js";

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const okApi = async (number) => ({ number, won: false });

test("sleep waits for the requested interval", async () => {
  const started = Date.now();
  await sleep(15);
  assert.ok(Date.now() - started >= 10);
  assert.equal(await sleep(0), undefined);
});

test("sleep rejects invalid durations", async () => {
  await assert.rejects(sleep(-1), RangeError);
  await assert.rejects(sleep(Infinity), RangeError);
});

test("sleep rejects when its signal is aborted", async () => {
  const controller = new AbortController();
  const pending = sleep(100, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(sleep(0, { signal: controller.signal }), { name: "AbortError" });
});

test("withTimeout returns a value resolved before the deadline", async () => {
  assert.equal(await withTimeout(Promise.resolve("ready"), 100), "ready");
});

test("withTimeout rejects with TimeoutError after the deadline", async () => {
  await assert.rejects(withTimeout(delay(40), 5), { name: "TimeoutError" });
});

test("withTimeout rejects when cancelled", async () => {
  const controller = new AbortController();
  const pending = withTimeout(delay(100), 200, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(withTimeout(Promise.reject(new Error("source")), 100), /source/);
  await assert.rejects(withTimeout(Promise.resolve(), -2), RangeError);
});

test("retry returns the first successful result", async () => {
  let calls = 0;
  const value = await retry(async () => {
    calls += 1;
    if (calls < 3) throw new Error("temporary");
    return "done";
  }, { retries: 2 });
  assert.equal(value, "done");
  assert.equal(calls, 3);
});

test("retry stops after the configured retries", async () => {
  let calls = 0;
  await assert.rejects(retry(async () => {
    calls += 1;
    throw new Error("offline");
  }, { retries: 2 }), /offline/);
  assert.equal(calls, 3);
});

test("retry validates zero retries and rejects invalid options", async () => {
  let calls = 0;
  await assert.rejects(retry(() => {
    calls += 1;
    throw new Error("failed");
  }, { retries: 0 }), /failed/);
  assert.equal(calls, 1);
  await assert.rejects(retry(() => 1, { retries: -1 }), RangeError);
  await assert.rejects(retry(null), TypeError);
});

test("retry respects shouldRetry", async () => {
  let calls = 0;
  await assert.rejects(retry(() => {
    calls += 1;
    throw new Error("permanent");
  }, { retries: 5, shouldRetry: () => false }), /permanent/);
  assert.equal(calls, 1);
});

test("retry supports a delay function", async () => {
  const waits = [];
  let calls = 0;
  const value = await retry(async () => {
    calls += 1;
    if (calls < 3) throw new Error("again");
    return "ok";
  }, { retries: 2, delay: (attempt) => { waits.push(attempt); return 0; } });
  assert.equal(value, "ok");
  assert.deepEqual(waits, [0, 1]);
});

test("retry aborts during its backoff", async () => {
  const controller = new AbortController();
  const pending = retry(() => Promise.reject(new Error("retry me")), {
    retries: 3,
    delay: 100,
    signal: controller.signal
  });
  await delay(5);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("checkOne returns a successful server result", async () => {
  const result = await checkOne("123456", { api: okApi });
  assert.equal(result.status, "checked");
  assert.deepEqual(result.result, { number: "123456", won: false });
});

test("checkOne rejects a short ticket without calling the API", async () => {
  let calls = 0;
  const result = await checkOne("12345", { api: async () => { calls += 1; } });
  assert.equal(result.status, "invalid");
  assert.equal(calls, 0);
});

test("checkOne rejects non-numeric ticket values", async () => {
  assert.equal((await checkOne("12A456", { api: okApi })).status, "invalid");
});

test("checkOne trims whitespace around a valid ticket", async () => {
  assert.equal((await checkOne(" 123456 ", { api: okApi })).number, "123456");
});

test("checkOne classifies a timeout and aborts its request", async () => {
  let aborted = false;
  const result = await checkOne("123456", {
    api: (_, { signal }) => new Promise((resolve) => {
      signal.addEventListener("abort", () => { aborted = true; resolve(null); }, { once: true });
    }),
    timeoutMs: 8
  });
  assert.equal(result.status, "timeout");
  assert.equal(aborted, true);
});

test("checkOne classifies a server error without throwing", async () => {
  const result = await checkOne("123456", { api: async () => { throw new Error("offline"); } });
  assert.equal(result.status, "error");
  assert.match(result.message, /offline/);
});

test("checkOne classifies a synchronous API error without throwing", async () => {
  const result = await checkOne("123456", { api: () => { throw new Error("sync"); } });
  assert.equal(result.status, "error");
  assert.match(result.message, /sync/);
});

test("checkOne classifies an externally aborted request", async () => {
  const controller = new AbortController();
  const pending = checkOne("123456", {
    api: (_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => {
        const error = new Error("cancelled");
        error.name = "AbortError";
        reject(error);
      }, { once: true });
    }),
    signal: controller.signal
  });
  controller.abort();
  assert.equal((await pending).status, "aborted");
});

test("checkOne classifies an API AbortError", async () => {
  const result = await checkOne("123456", {
    api: async () => {
      const error = new Error("request cancelled");
      error.name = "AbortError";
      throw error;
    }
  });
  assert.equal(result.status, "aborted");
});

test("checkOne reports missing API and invalid timeout as errors", async () => {
  assert.equal((await checkOne("123456")).status, "error");
  assert.equal((await checkOne("123456", { api: okApi, timeoutMs: -1 })).status, "error");
});

test("checkOne handles non-Error rejection values", async () => {
  const result = await checkOne("123456", { api: async () => { throw "offline"; } });
  assert.equal(result.status, "error");
  assert.equal(result.message, "offline");
});

test("checkOne passes an abort signal to the API", async () => {
  let receivedSignal;
  await checkOne("123456", { api: async (_, options) => {
    receivedSignal = options.signal;
    return "ok";
  } });
  assert.ok(receivedSignal instanceof AbortSignal);
});

test("mapLimit preserves input order despite variable completion times", async () => {
  const values = await mapLimit([30, 5, 15], 3, async (wait) => {
    await delay(wait);
    return wait;
  });
  assert.deepEqual(values, [30, 5, 15]);
});

test("mapLimit never exceeds the concurrency limit", async () => {
  let active = 0;
  let maximum = 0;
  await mapLimit([1, 2, 3, 4, 5], 2, async (value) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await delay(8);
    active -= 1;
    return value;
  });
  assert.equal(maximum, 2);
});

test("mapLimit limit one runs tasks sequentially", async () => {
  let active = 0;
  let maximum = 0;
  await mapLimit([1, 2, 3], 1, async (value) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await delay(1);
    active -= 1;
    return value;
  });
  assert.equal(maximum, 1);
});

test("mapLimit handles an empty array", async () => {
  assert.deepEqual(await mapLimit([], 3, async (item) => item), []);
});

test("mapLimit rejects when the mapper rejects", async () => {
  await assert.rejects(mapLimit([1], 1, async () => { throw new Error("mapper"); }), /mapper/);
});

test("mapLimit passes value, index, and source to the mapper", async () => {
  const source = ["a", "b"];
  const mapped = await mapLimit(source, 2, (value, index, values) => `${index}:${value}:${values.length}`);
  assert.deepEqual(mapped, ["0:a:2", "1:b:2"]);
});

test("mapLimit rejects a non-array input", async () => {
  await assert.rejects(mapLimit(null, 1, (value) => value), TypeError);
});

test("mapLimit rejects a zero concurrency limit", async () => {
  await assert.rejects(mapLimit([1], 0, (value) => value), RangeError);
});

test("mapLimit rejects a fractional concurrency limit", async () => {
  await assert.rejects(mapLimit([1], 1.5, (value) => value), RangeError);
});

test("mapLimit rejects a missing mapper", async () => {
  await assert.rejects(mapLimit([1], 1), TypeError);
});

test("mapLimit accepts a limit larger than the input", async () => {
  assert.deepEqual(await mapLimit([1, 2], 10, (value) => value * 2), [2, 4]);
});

test("checkMany checks all tickets and preserves their order", async () => {
  const results = await checkMany(["111111", "222222", "333333"], { limit: 2, api: okApi });
  assert.deepEqual(results.map((entry) => entry.number), ["111111", "222222", "333333"]);
  assert.ok(results.every((entry) => entry.status === "checked"));
});

test("checkMany caps active API calls at the requested limit", async () => {
  let active = 0;
  let maximum = 0;
  const api = async (number) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await delay(8);
    active -= 1;
    return { number };
  };
  await checkMany(["111111", "222222", "333333", "444444", "555555"], { limit: 3, api });
  assert.equal(maximum, 3);
});

test("checkMany returns per-ticket invalid results without throwing", async () => {
  const results = await checkMany(["123", "abcdef"], { limit: 2, api: okApi });
  assert.deepEqual(results.map((entry) => entry.status), ["invalid", "invalid"]);
});

test("checkMany marks every ticket aborted when given an aborted signal", async () => {
  const controller = new AbortController();
  controller.abort();
  const results = await checkMany(["111111", "222222"], {
    limit: 2,
    api: okApi,
    signal: controller.signal
  });
  assert.deepEqual(results.map((entry) => entry.status), ["aborted", "aborted"]);
});

test("checkMany reports timeout for only the slow ticket", async () => {
  const api = async (number) => {
    if (number === "222222") await delay(30);
    return { number };
  };
  const results = await checkMany(["111111", "222222"], { limit: 2, api, timeoutMs: 8 });
  assert.deepEqual(results.map((entry) => entry.status), ["checked", "timeout"]);
});

test("setBusy disables submit and enables cancel while running", () => {
  const elements = fakeElements();
  setBusy(elements, true);
  assert.equal(elements.submitButton.disabled, true);
  assert.equal(elements.cancelButton.disabled, false);
  assert.equal(elements.form.attributes["aria-busy"], "true");
});

test("setBusy restores controls after completion", () => {
  const elements = fakeElements();
  setBusy(elements, true);
  setBusy(elements, false);
  assert.equal(elements.submitButton.disabled, false);
  assert.equal(elements.cancelButton.disabled, true);
  assert.equal(elements.form.attributes["aria-busy"], "false");
});

test("showResult writes user-provided values through textContent", () => {
  const container = fakeResultContainer();
  const unsafe = '<img src=x onerror="alert(1)">';
  showResult(container, [{ number: unsafe, status: "invalid", message: "bad" }]);
  assert.equal(container.children[0].textContent, `${unsafe} — Буруу дугаар: bad`);
  assert.equal(container.children[0].innerHTML, undefined);
});

test("onSubmit checks the selected mode and reports measured and theoretical time", async () => {
  assert.deepEqual(parseNumbers(" 123456,\n234567; 345678 "), ["123456", "234567", "345678"]);
  const elements = fakeElements();
  elements.numberInput.value = "123456\n234567";
  elements.modeSelect.value = "three";
  let receivedOptions;
  const controller = createPageController({
    elements,
    averageMs: 100,
    checkManyFn: async (numbers, options) => {
      receivedOptions = options;
      return numbers.map((number) => ({ number, status: "checked", result: { won: false } }));
    }
  });
  await controller.onSubmit({ preventDefault() {} });
  assert.equal(receivedOptions.limit, 3);
  assert.equal(elements.results.children.length, 2);
  assert.match(elements.status.textContent, /Онолын ойролцоо: 100 мс/);
  assert.equal(elements.form.attributes["aria-busy"], "false");
});

test("cancel aborts the active onSubmit request", async () => {
  const elements = fakeElements();
  elements.numberInput.value = "123456";
  let receivedSignal;
  const controller = createPageController({
    elements,
    checkManyFn: (_, options) => new Promise((resolve) => {
      receivedSignal = options.signal;
      options.signal.addEventListener("abort", () => resolve([
        { number: "123456", status: "aborted", message: "cancelled" }
      ]), { once: true });
    })
  });
  const pending = controller.onSubmit({ preventDefault() {} });
  await Promise.resolve();
  controller.cancel();
  await pending;
  assert.equal(receivedSignal.aborted, true);
  assert.match(elements.results.children[0].textContent, /Цуцалсан/);
});

function fakeElements() {
  return {
    form: {
      attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; }
    },
    numberInput: { value: "", focus() { this.focused = true; } },
    modeSelect: { value: "sequential" },
    submitButton: { disabled: false },
    cancelButton: { disabled: true },
    status: { textContent: "" },
    results: fakeResultContainer()
  };
}

function fakeResultContainer() {
  return {
    children: [],
    ownerDocument: {
      createElement(tagName) { return { tagName, textContent: "", className: "" }; }
    },
    replaceChildren(...children) { this.children = children; }
  };
}
