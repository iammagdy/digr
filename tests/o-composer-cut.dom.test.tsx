// @vitest-environment jsdom
import { createElement, act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Composer, { ATTACH_WAIT_AR, type AttachedFile } from "../src/app/dashboard/chat/components/Composer";
import { checkCustomerText } from "../src/lib/agentMission/text";

const prevActEnv = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
let root: Root | undefined;
let host: HTMLElement | undefined;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  host?.remove();
  root = undefined;
  host = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
});

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
};

function setNativeValue(input: HTMLInputElement, value: string, inputType?: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  if (inputType) {
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data: value }));
  } else {
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

async function enterText(input: HTMLInputElement, value: string) {
  await act(async () => {
    setNativeValue(input, value);
  });
  await flush();
}

async function pasteText(input: HTMLInputElement, value: string) {
  await act(async () => {
    const pasteEv = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData?: { getData: (type: string) => string };
    };
    Object.defineProperty(pasteEv, "clipboardData", {
      value: { getData: () => value },
    });
    input.dispatchEvent(pasteEv);
    if (!pasteEv.defaultPrevented) {
      setNativeValue(input, value, "insertFromPaste");
    }
  });
  await flush();
}

async function deleteToText(input: HTMLInputElement, value: string) {
  await act(async () => {
    setNativeValue(input, value, "deleteContentBackward");
  });
  await flush();
}

function makeHarness(
  onSend: (text: string, attachedFile?: AttachedFile | null) => void | boolean | Promise<void | boolean>,
  onChangeSpy: (v: string) => void,
  opts?: { hero?: boolean; disabled?: boolean }
) {
  function Harness({ hero, disabled }: { hero?: boolean; disabled?: boolean }) {
    const [value, setValue] = useState("");
    return createElement(Composer, {
      hero,
      disabled,
      value,
      onChange: (v: string) => {
        onChangeSpy(v);
        setValue(v);
      },
      onSend,
    });
  }
  return createElement(Harness, { hero: opts?.hero, disabled: opts?.disabled });
}

async function mountComposer(
  onSend = vi.fn<(...args: any[]) => any>(),
  onChangeSpy = vi.fn<(v: string) => void>(),
  opts?: { hero?: boolean; disabled?: boolean }
) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(makeHarness(onSend, onChangeSpy, opts));
  });
  await flush();
  const input = host.querySelector("#chat-composer-input") as HTMLInputElement;
  await act(async () => {
    input.focus();
  });
  return {
    host,
    input,
    form: () => host!.querySelector("form") as HTMLFormElement,
    submitBtn: () => host!.querySelector("button[type=submit]") as HTMLButtonElement,
    paperclipBtn: () => host!.querySelector("form button[type=button][title]") as HTMLButtonElement,
    countEl: () => host!.querySelector("#chat-length-count") as HTMLElement | null,
    warnEl: () => host!.querySelector("#chat-length-warning") as HTMLElement | null,
    attachWaitEl: () => host!.querySelector("#chat-attach-wait") as HTMLElement | null,
    fileInput: () => host!.querySelector("#chat-file-attachment") as HTMLInputElement,
    rerender: async (nextOpts: { hero?: boolean; disabled?: boolean }) => {
      await act(async () => {
        root!.render(makeHarness(onSend, onChangeSpy, nextOpts));
      });
      await flush();
    },
  };
}

function makeDistinctString(length: number, prefix = "BEGIN_", suffix = "_END"): string {
  const fillLen = length - prefix.length - suffix.length;
  if (fillLen < 0) return "أ".repeat(length);
  return `${prefix}${"أ".repeat(fillLen)}${suffix}`;
}

describe.each([true, false])("Composer length feedback and paste (hero=%s)", (hero) => {
  it("has no maxlength attribute on the input", async () => {
    const ui = await mountComposer(vi.fn(), vi.fn(), { hero });
    expect(ui.input.hasAttribute("maxlength")).toBe(false);
    expect(ui.input.maxLength).toBe(-1);
  });

  const boundaryRows: Array<{
    label: string;
    len: number;
    expectedCount: string | null;
    expectedWarn: string | null;
    sendEnabled: boolean;
  }> = [
    { label: "d, short (12)", len: 12, expectedCount: null, expectedWarn: null, sendEnabled: true },
    { label: "valid paste beyond old cutoff (3500)", len: 3500, expectedCount: null, expectedWarn: null, sendEnabled: true },
    { label: "e (3799)", len: 3799, expectedCount: null, expectedWarn: null, sendEnabled: true },
    { label: "first count (3800)", len: 3800, expectedCount: "متبقٍّ ٢٠٠ حرفًا", expectedWarn: null, sendEnabled: true },
    { label: "a (3925)", len: 3925, expectedCount: "متبقٍّ ٧٥ حرفًا", expectedWarn: null, sendEnabled: true },
    { label: "last spare (3999)", len: 3999, expectedCount: "متبقٍّ ١ حرفًا", expectedWarn: null, sendEnabled: true },
    {
      label: "first over (4001)",
      len: 4001,
      expectedCount: null,
      expectedWarn: "نصّك أطول من الحد المسموح (٤٬٠٠٠ حرف) بـ ١ حرفًا، ولن يُرسَل قبل تقصيره. اختصره أو قسّمه على أكثر من طلب.",
      sendEnabled: false,
    },
    {
      label: "b, paste (5500)",
      len: 5500,
      expectedCount: null,
      expectedWarn: "نصّك أطول من الحد المسموح (٤٬٠٠٠ حرف) بـ ١٬٥٠٠ حرفًا، ولن يُرسَل قبل تقصيره. اختصره أو قسّمه على أكثر من طلب.",
      sendEnabled: false,
    },
  ];

  it.each(boundaryRows)("$label", async ({ len, expectedCount, expectedWarn, sendEnabled }) => {
    const onChangeSpy = vi.fn();
    const ui = await mountComposer(vi.fn(), onChangeSpy, { hero });
    const text = makeDistinctString(len, "S_", `_E${len}`);
    await pasteText(ui.input, text);

    expect(ui.input.value).toBe(text);
    expect(ui.input.value.length).toBe(len);
    expect(onChangeSpy).toHaveBeenLastCalledWith(text);
    expect(ui.submitBtn().disabled).toBe(!sendEnabled);

    if (expectedCount !== null) {
      const countEl = ui.countEl();
      expect(countEl).not.toBeNull();
      expect(countEl!.textContent).toBe(expectedCount);
      expect(countEl!.className).toBe("m-0 text-center text-xs text-mut");
      expect(ui.input.getAttribute("aria-describedby")).toBe("chat-length-count");
      expect(checkCustomerText(countEl!.textContent ?? "")).toEqual({ issues: [], text: expectedCount });
    } else {
      expect(ui.countEl()).toBeNull();
    }

    const warnEl = ui.warnEl();
    expect(warnEl).not.toBeNull();
    expect(warnEl!.getAttribute("role")).toBe("status");
    expect(warnEl!.getAttribute("aria-atomic")).toBe("true");
    if (expectedWarn !== null) {
      expect(warnEl!.textContent).toBe(expectedWarn);
      expect(warnEl!.className).toBe("m-0 w-full min-w-0 text-start text-sm leading-relaxed text-warning");
      expect(ui.input.getAttribute("aria-describedby")).toBe("chat-length-warning");
      expect(checkCustomerText(warnEl!.textContent ?? "")).toEqual({ issues: [], text: expectedWarn });
    } else {
      expect(warnEl!.textContent).toBe("");
      expect(warnEl!.className).toContain("sr-only");
      if (expectedCount === null) {
        expect(ui.input.getAttribute("aria-describedby")).toBeNull();
      }
    }
  });

  it("submits intact 3500-char pasted list without truncation", async () => {
    const onSend = vi.fn();
    const ui = await mountComposer(onSend, vi.fn(), { hero });
    const listText = `id_first,${"x,".repeat(1740)}id_last_3500`.slice(0, 3500);
    await pasteText(ui.input, listText);
    expect(ui.input.value).toBe(listText);

    await act(async () => {
      ui.submitBtn().click();
    });
    await flush();

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(listText, null);
  });

  it("b -> c in the same mount: blocks oversize send, then recovers at 4000 and handles true/false onSend", async () => {
    const onSend = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(false);
    const ui = await mountComposer(onSend, vi.fn(), { hero });
    const text5500 = makeDistinctString(5500, "B_", "_END5500");

    await pasteText(ui.input, text5500);
    expect(ui.submitBtn().disabled).toBe(true);
    expect(ui.warnEl()!.textContent).toBe(
      "نصّك أطول من الحد المسموح (٤٬٠٠٠ حرف) بـ ١٬٥٠٠ حرفًا، ولن يُرسَل قبل تقصيره. اختصره أو قسّمه على أكثر من طلب."
    );

    // Button click, Enter keydown, and direct form submit all fail to send, keep text, and keep focus.
    await act(async () => {
      ui.submitBtn().click();
      ui.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
      const submitEv = new Event("submit", { bubbles: true, cancelable: true });
      ui.form().dispatchEvent(submitEv);
      expect(submitEv.defaultPrevented).toBe(true);
    });
    await flush();

    expect(onSend).not.toHaveBeenCalled();
    expect(ui.input.value).toBe(text5500);
    expect(document.activeElement).toBe(ui.input);

    // Delete to exactly 4000 (c).
    const text4000 = text5500.slice(0, 4000);
    await deleteToText(ui.input, text4000);

    expect(ui.warnEl()!.textContent).toBe("");
    expect(ui.warnEl()!.className).toContain("sr-only");
    expect(ui.countEl()!.textContent).toBe("متبقٍّ ٠ حرفًا");
    expect(checkCustomerText(ui.countEl()!.textContent ?? "")).toEqual({ issues: [], text: "متبقٍّ ٠ حرفًا" });
    expect(ui.submitBtn().disabled).toBe(false);
    expect(ui.submitBtn().textContent).not.toContain("جارٍ الإرسال");

    // Submit once -> clears text & feedback.
    await act(async () => {
      ui.form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(text4000, null);
    expect(ui.input.value).toBe("");
    expect(ui.countEl()).toBeNull();

    // Repeat with false return -> text survives.
    await enterText(ui.input, text4000);
    await act(async () => {
      ui.form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(ui.input.value).toBe(text4000);
  });

  it("enforces regression controls: blank, trimmed short, trailing space over 4000, surrogate pair, editable over-limit", async () => {
    const onSend = vi.fn();
    const ui = await mountComposer(onSend, vi.fn(), { hero });

    await enterText(ui.input, "");
    expect(ui.submitBtn().disabled).toBe(true);
    await enterText(ui.input, "   ");
    expect(ui.submitBtn().disabled).toBe(true);

    // 4000 + trailing space = 4001 raw -> blocked
    await enterText(ui.input, "أ".repeat(4000) + " ");
    expect(ui.submitBtn().disabled).toBe(true);
    expect(ui.warnEl()!.textContent).toContain("بـ ١ حرفًا");

    // 3999 + surrogate pair emoji = 4001 UTF-16 units -> blocked
    await enterText(ui.input, "أ".repeat(3999) + "😀");
    expect(ui.input.value.length).toBe(4001);
    expect(ui.submitBtn().disabled).toBe(true);

    // Remains editable while over-limit
    await enterText(ui.input, "أ".repeat(4002));
    expect(ui.input.value.length).toBe(4002);

    // Short padded message sends trimmed
    await enterText(ui.input, "  طلب قصير  ");
    expect(ui.submitBtn().disabled).toBe(false);
    await act(async () => {
      ui.form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(onSend).toHaveBeenCalledWith("طلب قصير", null);
  });

  it("preserves paperclip and attachment flow across over-limit, delete-to-4000, disabled pending, invalid file, and double-submit", async () => {
    let resolveSend!: () => void;
    const pendingSend = vi.fn<(text: string, attachedFile?: AttachedFile | null) => Promise<void>>(
      () =>
        new Promise<void>((r) => {
          resolveSend = r;
        })
    );
    const ui = await mountComposer(pendingSend, vi.fn(), { hero });

    const csvFile = new File(["col\nval1\n"], "exclude.csv", { type: "text/csv" });
    await act(async () => {
      Object.defineProperty(ui.fileInput(), "files", { value: [csvFile], configurable: true });
      ui.fileInput().dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
    });
    await flush();

    // Empty text with valid file is eligible
    expect(ui.submitBtn().disabled).toBe(false);
    expect(ui.host.textContent).toContain("exclude.csv");

    // Over-limit blocks send even with file, keeps chip and paperclip enabled with unchanged title
    await pasteText(ui.input, "أ".repeat(4001));
    expect(ui.submitBtn().disabled).toBe(true);
    expect(ui.paperclipBtn().disabled).toBe(false);
    expect(ui.paperclipBtn().title).toBe("إرفاق ملف استبعاد بصيغة إكسل أو سي إس في");
    expect(ui.host.textContent).toContain("exclude.csv");

    await act(async () => {
      const ev = new Event("submit", { bubbles: true, cancelable: true });
      ui.form().dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    });
    expect(pendingSend).not.toHaveBeenCalled();

    // Delete to 4000 and submit -> sends text + same file; second submit while pending is ignored
    const text4000 = "أ".repeat(4000);
    await deleteToText(ui.input, text4000);
    expect(ui.submitBtn().disabled).toBe(false);

    await act(async () => {
      ui.form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      ui.form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(pendingSend).toHaveBeenCalledTimes(1);
    expect(pendingSend.mock.calls[0][0]).toBe(text4000);
    expect((pendingSend.mock.calls[0][1] as AttachedFile).name).toBe("exclude.csv");

    await act(async () => {
      resolveSend();
    });
    await flush();

    // Invalid file retains error
    const pdfFile = new File(["%PDF"], "bad.pdf", { type: "application/pdf" });
    await act(async () => {
      Object.defineProperty(ui.fileInput(), "files", { value: [pdfFile], configurable: true });
      ui.fileInput().dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(ui.host.textContent).toContain("ملفات بي دي إف والمستندات المصورة غير مدعومة حاليًا. يدعم ديجر ملفات استبعاد بصيغتي إكسل وسي إس في فقط.");

    // Disabled pending state shows ATTACH_WAIT_AR and pending label
    await ui.rerender({ hero, disabled: true });
    expect(ui.paperclipBtn().disabled).toBe(true);
    expect(ui.paperclipBtn().title).toBe(ATTACH_WAIT_AR);
    expect(ui.attachWaitEl()?.textContent).toBe(ATTACH_WAIT_AR);
    expect(ui.submitBtn().textContent).toBe("جارٍ الإرسال…");
  });
});
