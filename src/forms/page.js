/**
 * The browser: the person's own installed Chrome or Edge, driven through
 * playwright-core in a VISIBLE window, so the person sees every field the tool
 * fills and does the rest themselves.
 *
 * What this code never does:
 *   - press the button that sends a form (click() refuses any element that
 *     would submit, see WOULD_SUBMIT_JS);
 *   - touch a captcha or bot check: it only detects one, to tell the person;
 *   - hide that it is automated: no stealth plugins, no fingerprint changes,
 *     no changed user agent. Chrome shows its own "controlled by automated
 *     test software" bar;
 *   - fill anything on a page outside the provider's trusted ground: every
 *     write first checks the page address with the caller's trust rule.
 */

/** Element kinds of a describe, see ../ai/mapping.js FIELD_KINDS. */
const DESCRIBE_FIELDS_JS = (maxFields) => {
  const clean = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const labelOf = (el) => {
    const parts = [];
    if (el.labels) for (const l of Array.from(el.labels)) parts.push(l.innerText);
    const aria = el.getAttribute("aria-label");
    if (aria) parts.push(aria);
    const by = el.getAttribute("aria-labelledby");
    if (by) for (const id of by.split(/\s+/)) { const n = document.getElementById(id); if (n) parts.push(n.innerText); }
    if (parts.length === 0 && el.title) parts.push(el.title);
    return clean(parts.join(" "), 200);
  };
  const typeOf = (el) => el.tagName === "INPUT" ? (el.getAttribute("type") || "text").toLowerCase() : el.tagName.toLowerCase();
  const kindOf = (t) => ({ email: "email", tel: "tel", url: "url", number: "number", date: "date", textarea: "textarea", select: "select", radio: "radio", checkbox: "checkbox" })[t] || "text";
  const usable = (el) => {
    const t = typeOf(el);
    if (["hidden", "submit", "button", "reset", "image", "file", "password"].includes(t)) return false;
    if (el.disabled || el.readOnly) return false;
    if (el.closest("[aria-hidden='true']")) return false;
    if (t === "checkbox" || t === "radio") return visible(el) || (el.labels && Array.from(el.labels).some(visible));
    return visible(el);
  };
  const controlsIn = (root) => Array.from(root.querySelectorAll("input, select, textarea")).filter(usable);
  let root = document.body;
  let best = 0;
  for (const f of Array.from(document.forms)) { const n = controlsIn(f).length; if (n > best) { best = n; root = f; } }
  document.querySelectorAll("[data-aidr-field]").forEach((el) => { el.removeAttribute("data-aidr-field"); el.removeAttribute("data-aidr-option"); });
  const fields = [];
  const groups = new Map();
  let n = 0;
  for (const el of controlsIn(root)) {
    const t = typeOf(el);
    if (t === "radio") {
      const key = el.name || ("radio-" + n);
      let group = groups.get(key);
      if (!group) {
        if (fields.length >= maxFields) break;
        const fs = el.closest("fieldset");
        const legend = fs ? fs.querySelector("legend") : null;
        const rg = el.closest("[role='radiogroup']");
        group = { id: "f" + (++n), kind: "radio", label: clean(legend ? legend.innerText : (rg ? rg.getAttribute("aria-label") : ""), 200), name: clean(el.name, 100), placeholder: "", required: false, maxLength: null, options: [] };
        groups.set(key, group);
        fields.push(group);
      }
      group.required = group.required || el.required;
      const label = labelOf(el);
      const value = el.value && el.value !== "on" ? clean(el.value, 100) : (label || "option " + (group.options.length + 1));
      el.setAttribute("data-aidr-field", group.id);
      el.setAttribute("data-aidr-option", String(group.options.length));
      group.options.push({ value, label: label || value });
      continue;
    }
    if (fields.length >= maxFields) break;
    const id = "f" + (++n);
    el.setAttribute("data-aidr-field", id);
    const field = { id, kind: kindOf(t), label: labelOf(el), name: clean(el.name || el.id, 100), placeholder: clean(el.getAttribute("placeholder"), 100), required: Boolean(el.required || el.getAttribute("aria-required") === "true"), maxLength: el.maxLength > 0 ? el.maxLength : null, options: [] };
    if (t === "select") field.options = Array.from(el.options).slice(0, 300).map((o) => ({ value: clean(o.value, 100), label: clean(o.textContent, 100) }));
    fields.push(field);
  }
  const h1 = document.querySelector("h1");
  return { pageTitle: clean(document.title, 150), heading: clean(h1 ? h1.innerText : "", 150), fields };
}

/**
 * True when clicking the element would send a form: a submit input or image,
 * or a button of type submit that belongs to a form. The tool never clicks
 * such an element.
 */
const WOULD_SUBMIT_JS = (sel) => {
  const el = document.querySelector(sel);
  if (!el) return false;
  const target = el.closest("button, input") || el;
  if (target.tagName === "INPUT") return ["submit", "image"].includes((target.type || "").toLowerCase()) && Boolean(target.form);
  if (target.tagName === "BUTTON") return (target.type || "submit").toLowerCase() === "submit" && Boolean(target.form);
  return false;
}

const SELECT_OPTION_JS = ([sel, wanted]) => {
  const el = document.querySelector(sel);
  if (!el || el.tagName !== "SELECT") return false;
  const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  const w = norm(wanted);
  const opt = Array.from(el.options).find((o) => norm(o.value) === w) || Array.from(el.options).find((o) => norm(o.textContent) === w);
  if (!opt) return false;
  el.value = opt.value;
  opt.selected = true;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

const CHECK_JS = (sel) => {
  const el = document.querySelector(sel);
  if (!el) throw new Error("not found");
  el.scrollIntoView({ block: "center" });
  const isBox = el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio");
  if (!isBox) { el.click(); return; }
  if (el.checked) return;
  el.click();
  if (!el.checked) {
    el.checked = true;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

const SET_VALUE_JS = ([sel, value]) => {
  const el = document.querySelector(sel);
  if (!el) throw new Error("not found");
  el.focus();
  const proto = Object.getPrototypeOf(el);
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.blur();
}

/**
 * Finds a captcha or bot check on the page, only to tell the person about it.
 * Nothing is read from it and nothing is done with it.
 */
const DETECT_CAPTCHA_JS = () => {
  const q = (s) => { try { return document.querySelector(s); } catch (e) { return null; } };
  const param = (src, name) => { try { return new URL(src, location.href).searchParams.get(name); } catch (e) { return null; } };
  if (q(".cf-turnstile") || q("#cf-turnstile") || q('input[name="cf-turnstile-response"]') || q('iframe[src*="challenges.cloudflare.com"]')) return "turnstile";
  if (q(".h-captcha") || q('iframe[src*="hcaptcha.com"]')) return "hcaptcha";
  const scripts = Array.from(document.querySelectorAll('script[src*="recaptcha/api.js"], script[src*="recaptcha/enterprise.js"]'));
  const renderKeys = scripts.map((s) => param(s.src, "render")).filter((r) => r && r !== "explicit" && r !== "onload");
  const widget = q(".g-recaptcha");
  const anchor = q('iframe[src*="/recaptcha/api2/anchor"]') || q('iframe[src*="/recaptcha/enterprise/anchor"]');
  const v3Badge = !widget && anchor && param(anchor.src, "size") === "invisible" && renderKeys.includes(param(anchor.src, "k"));
  if (!v3Badge && (widget || anchor)) return "recaptcha_v2";
  if (renderKeys.length > 0 || v3Badge) return "recaptcha_v3";
  return null;
}

export class UntrustedPageError extends Error {
  constructor(url) {
    super(`The page is at ${url}, which is not on the provider's trusted ground`)
    this.name = "UntrustedPageError"
    this.url = url
  }
}

export class BrowserUnavailableError extends Error {
  constructor(message) {
    super(message)
    this.name = "BrowserUnavailableError"
  }
}

/**
 * A provider's form page in the browser.
 */
export class FormPage {
  /**
   * @param {import("playwright-core").Page} page
   * @param {(url: string) => boolean} isTrusted the trust rule of this provider
   */
  constructor(page, isTrusted) {
    this.page = page
    this.isTrusted = isTrusted
  }

  async goto(url) {
    await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 })
    // Forms built by a script render after the document; give them a moment.
    await this.page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined)
  }

  currentUrl() {
    return this.page.url()
  }

  isTrustedNow() {
    return this.isTrusted(this.currentUrl())
  }

  assertTrusted() {
    if (!this.isTrustedNow()) throw new UntrustedPageError(this.currentUrl())
  }

  /** True as soon as the selector matches, false after the timeout or for a selector that does not parse. */
  async waitForSelector(selector, timeoutMs) {
    try {
      await this.page.locator(selector).first().waitFor({ state: "attached", timeout: timeoutMs })
      return true
    } catch {
      return false
    }
  }

  /** Replace the field's value, the way typing would. */
  async fill(selector, value) {
    this.assertTrusted()
    const locator = this.page.locator(selector).first()
    try {
      await locator.fill(value, { timeout: 5_000 })
    } catch {
      // A field the page hides behind its own widget: set the value and fire the events typing fires.
      await this.page.evaluate(SET_VALUE_JS, [selector, value])
    }
  }

  /** Choose the option whose value or visible text is `value` (case ignored). False when there is none. */
  async selectOption(selector, value) {
    this.assertTrusted()
    return (await this.page.evaluate(SELECT_OPTION_JS, [selector, value])) === true
  }

  /** Tick a checkbox or radio button; a ticked box stays ticked. */
  async check(selector) {
    this.assertTrusted()
    await this.page.evaluate(CHECK_JS, selector)
  }

  /**
   * Click an element that moves the form along (a tab, a Next button). Never
   * an element that sends the form.
   * @returns {Promise<boolean>} false when the click was refused because it would submit
   */
  async click(selector) {
    this.assertTrusted()
    if (await this.page.evaluate(WOULD_SUBMIT_JS, selector)) return false
    await this.page.locator(selector).first().click({ timeout: 5_000 })
    return true
  }

  async bodyText() {
    try {
      return await this.page.evaluate("document.body ? document.body.innerText : ''")
    } catch {
      return ""
    }
  }

  /** The kind of captcha or bot check on the page, or null. Detection only. */
  async detectCaptcha() {
    try {
      return await this.page.evaluate(DETECT_CAPTCHA_JS)
    } catch {
      return null
    }
  }

  /**
   * The form's fields as the page shows them (labels, names, types, options,
   * required flags), without any value. Each field is marked on the page with
   * data-aidr-field so a mapping can fill it later.
   * @returns {Promise<import("../ai/mapping.js").FormDescription>}
   */
  async describeFields(maxFields = 60) {
    this.assertTrusted()
    return await this.page.evaluate(DESCRIBE_FIELDS_JS, maxFields)
  }

  async close() {
    await this.page.close().catch(() => undefined)
  }
}

/** The selector of a field marked by describeFields. */
export function markedFieldSelector(fieldId, optionIndex) {
  const base = `[data-aidr-field="${fieldId.replace(/[^a-z0-9]/gi, "")}"]`
  return optionIndex === undefined ? base : `${base}[data-aidr-option="${Number(optionIndex)}"]`
}

/**
 * Start the person's own browser: Chrome, else Edge, in a visible window
 * (headless only for the tests). Nothing is downloaded.
 * @param {{ headless?: boolean, channels?: string[] }} [options]
 */
export async function launchBrowser(options = {}) {
  let playwright
  try {
    playwright = await import("playwright-core")
  } catch {
    throw new BrowserUnavailableError("The browser part (playwright-core) is not installed. Run npm install in the tool's folder, or fill the forms by hand with the values the tool prints.")
  }
  const channels = options.channels ?? ["chrome", "msedge"]
  for (const channel of channels) {
    try {
      const browser = await playwright.chromium.launch({ channel, headless: options.headless ?? false })
      const context = await browser.newContext({ viewport: options.headless ? { width: 1280, height: 900 } : null })
      return { browser, context, channel }
    } catch {
      // Try the next browser.
    }
  }
  throw new BrowserUnavailableError("Neither Google Chrome nor Microsoft Edge could be started. Install one of them, or fill the forms by hand with the values the tool prints.")
}

/**
 * Open a new tab for one provider.
 * @param {import("playwright-core").BrowserContext} context
 * @param {(url: string) => boolean} isTrusted
 * @param {{ onDialog?: (message: string) => void, onLeaveTrusted?: (url: string) => void }} [hooks]
 */
export async function openFormPage(context, isTrusted, hooks = {}) {
  const page = await context.newPage()
  // A page message (alert or confirm) appears when the person presses the
  // page's own button. The tool cannot show it in the window, so it accepts
  // it and prints the text in the terminal.
  page.on("dialog", (dialog) => {
    hooks.onDialog?.(dialog.message())
    void (dialog.type() === "prompt" ? dialog.dismiss() : dialog.accept()).catch(() => undefined)
  })
  let warnedFor = null
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return
    const url = frame.url()
    if (url === "about:blank" || isTrusted(url)) return
    let host = url
    try {
      host = new URL(url).hostname
    } catch {
      // keep the raw address
    }
    if (warnedFor === host) return
    warnedFor = host
    hooks.onLeaveTrusted?.(url)
  })
  return new FormPage(page, isTrusted)
}
