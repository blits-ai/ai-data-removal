/**
 * The browser: the person's own installed Chrome or Edge, driven through
 * playwright-core. In the guided forms step the window is VISIBLE and the
 * person presses the form's own button. In the automatic mode (autopilot) the
 * tool presses it, after the same checks, and the window may be hidden.
 *
 * What this code never does:
 *   - touch a captcha or bot check: it only detects one. A form with a check
 *     the visitor has to answer is never sent by the tool;
 *   - hide that it is automated: no stealth plugins, no fingerprint changes,
 *     no changed user agent. Chrome shows its own "controlled by automated
 *     test software" bar;
 *   - fill or send anything on a page outside the provider's trusted ground:
 *     every write and every press first checks the page address with the
 *     caller's trust rule;
 *   - press a button that sends a form through click(): that one refuses
 *     (see WOULD_SUBMIT_JS). Sending goes through submit() only, which the
 *     guided step never calls.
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
  // The form's own words and the page's path: for the built in reader, to tell a privacy form from a newsletter box. Never sent to a model.
  const around = root === document.body ? (document.querySelector("main") || document.body) : root;
  return { pageTitle: clean(document.title, 150), heading: clean(h1 ? h1.innerText : "", 150), formText: clean(around.innerText, 800), pagePath: clean(location.pathname, 200), fields };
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

/**
 * The labels of the fields the form requires that are still empty, inside the
 * form that holds `sel` (or the whole page). A ticked box and a chosen radio
 * count as filled.
 */
const MISSING_REQUIRED_JS = (sel) => {
  const clean = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, 80);
  const anchor = sel ? document.querySelector(sel) : null;
  const root = (anchor && (anchor.closest("form") || anchor)) || document.body;
  const visible = (el) => { const st = getComputedStyle(el); const r = el.getBoundingClientRect(); return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0; };
  const out = [];
  const radiosSeen = new Set();
  for (const el of Array.from(root.querySelectorAll("input, select, textarea"))) {
    const t = el.tagName === "INPUT" ? (el.getAttribute("type") || "text").toLowerCase() : el.tagName.toLowerCase();
    if (["hidden", "submit", "button", "reset", "image"].includes(t) || el.disabled) continue;
    // Many forms mark a required field only with a star behind its label and say so after the press.
    const words = [el.labels && el.labels[0] && el.labels[0].innerText, el.getAttribute("aria-label"), el.getAttribute("placeholder")].map((w) => String(w || "").trim());
    const starred = t !== "checkbox" && t !== "radio" && words.some((w) => /\*$|\(required\)$/i.test(w));
    const required = el.required || el.getAttribute("aria-required") === "true" || starred;
    if (!required) continue;
    const label = clean((el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.name || el.id || t);
    if (t === "radio") {
      if (radiosSeen.has(el.name)) continue;
      radiosSeen.add(el.name);
      if (!root.querySelector('input[type="radio"][name="' + CSS.escape(el.name) + '"]:checked')) out.push(label);
      continue;
    }
    if (t === "checkbox") { if (!el.checked && (visible(el) || (el.labels && Array.from(el.labels).some(visible)))) out.push(label); continue; }
    if (!visible(el)) continue;
    if (!String(el.value || "").trim()) out.push(label);
  }
  return out;
}

/**
 * Marks the control that sends the form holding the fields the tool filled
 * (data-aidr-field), or the form of `sel`. Returns true when there is exactly
 * one clear choice.
 */
const MARK_SUBMIT_JS = (sel) => {
  document.querySelectorAll("[data-aidr-submit]").forEach((el) => el.removeAttribute("data-aidr-submit"));
  const anchor = sel ? document.querySelector(sel) : document.querySelector("[data-aidr-field]");
  if (!anchor) return false;
  const form = anchor.closest("form");
  const visible = (el) => { const st = getComputedStyle(el); const r = el.getBoundingClientRect(); return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0 && !el.disabled; };
  let candidates = [];
  if (form) {
    candidates = Array.from(form.querySelectorAll('button, input[type="submit"], input[type="image"]')).filter((el) => {
      if (!visible(el)) return false;
      if (el.tagName === "INPUT") return true;
      return (el.getAttribute("type") || "submit").toLowerCase() === "submit";
    });
  }
  if (candidates.length === 0) {
    // A page built without a form element: one button with sending words near the fields.
    const scope = form || anchor.closest("main, section, [role='form'], body") || document.body;
    const words = /^(submit|send|request|opt.?out|remove|delete|erase|continue|confirm|verstuur|verzenden|absenden|senden|envoyer|enviar)/i;
    candidates = Array.from(scope.querySelectorAll("button, [role='button']")).filter((el) => visible(el) && words.test((el.innerText || el.getAttribute("aria-label") || "").trim()));
  }
  if (candidates.length !== 1) {
    const words = /submit|send|request|opt.?out|remove|delete|erase|verstuur|verzend|absenden|senden|envoyer|enviar/i;
    const named = candidates.filter((el) => words.test((el.innerText || el.value || el.getAttribute("aria-label") || "").trim()));
    if (named.length !== 1) return false;
    candidates = named;
  }
  candidates[0].setAttribute("data-aidr-submit", "1");
  return true;
}

/**
 * On a page a verification link leads to: marks the one button or link that
 * confirms the request, when there is exactly one. Returns its words, or null.
 */
const MARK_CONFIRM_JS = () => {
  document.querySelectorAll("[data-aidr-confirm]").forEach((el) => el.removeAttribute("data-aidr-confirm"));
  const visible = (el) => { const st = getComputedStyle(el); const r = el.getBoundingClientRect(); return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0 && !el.disabled; };
  const words = /^(yes[, ]|confirm|verify|continue|remove|delete|erase|opt.?out|submit|proceed|bevestig|bestätigen|confirmer)/i;
  const not = /cancel|no,|keep|sign ?(in|up)|log ?in|subscribe|cookie|accept all|decline|reject/i;
  const found = Array.from(document.querySelectorAll('button, input[type="submit"], [role="button"], a')).filter((el) => {
    if (!visible(el)) return false;
    const text = (el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    return text.length > 0 && text.length <= 60 && words.test(text) && !not.test(text);
  });
  if (found.length !== 1) return null;
  found[0].setAttribute("data-aidr-confirm", "1");
  return (found[0].innerText || found[0].value || "").replace(/\s+/g, " ").trim().slice(0, 60);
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

  /**
   * Press the control that sends the form. Only the automatic mode calls
   * this, after it checked that the page is the provider's, that no captcha
   * waits for an answer and that no required field is empty.
   */
  async submit(selector) {
    this.assertTrusted()
    await this.page.locator(selector).first().click({ timeout: 8_000 })
    await this.page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined)
    await this.page.waitForTimeout(1_500).catch(() => undefined)
  }

  /** The labels of required fields that are still empty in the form of `selector` (or on the page). */
  async missingRequired(selector) {
    try {
      return await this.page.evaluate(MISSING_REQUIRED_JS, selector ?? null)
    } catch {
      return []
    }
  }

  /**
   * Find the control that sends the form the tool filled in. Returns its
   * selector, or null when the page has no single clear one.
   * @param {string} [formSelector]
   */
  async findSubmit(formSelector) {
    this.assertTrusted()
    try {
      return (await this.page.evaluate(MARK_SUBMIT_JS, formSelector ?? null)) ? "[data-aidr-submit]" : null
    } catch {
      return null
    }
  }

  /**
   * On a page a verification link leads to: the one button that confirms the
   * request. Returns its selector and words, or null.
   */
  async findConfirm() {
    this.assertTrusted()
    try {
      const words = await this.page.evaluate(MARK_CONFIRM_JS)
      return words ? { selector: "[data-aidr-confirm]", words } : null
    } catch {
      return null
    }
  }

  /** Wait until the page shows a field to fill in; a form built by a script can come late. False when none comes. */
  async waitForFields(timeoutMs = 10_000) {
    try {
      await this.page.locator("input:visible:not([type=hidden]), textarea:visible, select:visible").first().waitFor({ state: "visible", timeout: timeoutMs })
      return true
    } catch {
      return false
    }
  }

  /** Whether a text field the tool filled in is still on the page with its value: the form was not taken. */
  async stillFilled() {
    try {
      return await this.page.evaluate(() =>
        Array.from(document.querySelectorAll("input[data-aidr-field], textarea[data-aidr-field]")).some((el) => {
          const r = el.getBoundingClientRect();
          return !["checkbox", "radio"].includes(el.type) && r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && String(el.value || "").trim() !== "";
        }),
      )
    } catch {
      return false
    }
  }

  /** The words on the control `selector` points at (a button's text), to check what pressing it would do. */
  async wordsOf(selector) {
    try {
      return await this.page.evaluate((sel) => {
        const el = document.querySelector(sel);
        return el ? String(el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 80) : "";
      }, selector)
    } catch {
      return ""
    }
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
    const { pageTitle, heading, fields } = await this.readForm(maxFields)
    return { pageTitle, heading, fields }
  }

  /**
   * The same description, with the form's own words and the page's path next
   * to it. Only the built in reader (./rules.js) uses those two, on this
   * computer; they are never part of what a model gets.
   * @returns {Promise<import("../ai/mapping.js").FormDescription & { formText: string, pagePath: string }>}
   */
  async readForm(maxFields = 60) {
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
