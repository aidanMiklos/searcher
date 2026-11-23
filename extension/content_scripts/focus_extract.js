// Finds the text being read in this frame, for focus mode. Injected on demand after Readability.
// The value of the last expression is the result: plain data, never HTML, so that the page showing
// it can rebuild it from allowed elements only.
(() => {
  const MIN_LENGTH = 250;
  const MATH = new Set(("math semantics annotation mrow mi mn mo ms mtext mspace msup msub msubsup " +
    "mfrac msqrt mroot mover munder munderover mtable mtr mtd mstyle mpadded mphantom menclose " +
    "mmultiscripts mprescripts merror").split(" "));
  const KEEP = new Set(("p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code em strong b i u s del ins " +
    "sub sup br hr table caption thead tbody tfoot tr th td dl dt dd figure figcaption a img kbd " +
    "samp var mark q cite abbr small div").split(" "));
  const AS_DIV = new Set("article section main header footer details summary address center body"
    .split(" "));
  const DROP = new Set(("script style noscript template button input select textarea svg canvas " +
    "video audio iframe frame object embed dialog head link meta").split(" "));
  const FURNITURE = "nav, header, footer, aside, form, [role=navigation], [role=banner], " +
    "[role=contentinfo], [role=complementary], [role=search], [role=dialog]";

  // Formulas are text, even as images.
  const FORMULA_IMAGE = /(^|[\s_-])(math|latex|tex|equation)($|[\s_-])/i;

  const normalize = (s) => s.replace(/\s+/g, " ").trim();

  function httpUrl(value, base) {
    try {
      const url = new URL(value, base);
      return /^https?:$/.test(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  }

  // Wikipedia hides the MathML of a formula and shows an image of it.
  const isHiddenFormula = (e) =>
    e.matches(".mwe-math-mathml-a11y") || e.closest(".mwe-math-mathml-a11y") !== null;

  // Returns a list of nodes: strings, or { tag, attrs, children }.
  function serialize(node, live, depth = 0) {
    if (node.nodeType === Node.TEXT_NODE) return node.data ? [node.data] : [];
    const isElement = node.nodeType === Node.ELEMENT_NODE;
    if (!isElement && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return [];
    const tag = isElement ? node.localName : "";
    if (isElement) {
      // aria-hidden leaves out the visual copy of KaTeX and MathJax formulas; their MathML stays.
      if (DROP.has(tag) || node.hidden || node.getAttribute("aria-hidden") === "true") return [];
      if (live) {
        const style = getComputedStyle(node);
        const hidden = style.display === "none" || style.visibility === "hidden";
        if (hidden && !isHiddenFormula(node)) return [];
        if (node.matches(FURNITURE)) return [];
      }
    }
    const children = [];
    // Deeply nested pages would overflow the stack; keep their text only.
    if (depth > 400) return [node.textContent];
    for (const child of node.childNodes) children.push(...serialize(child, live, depth + 1));
    if (!isElement) return children;
    const attrs = {};
    if (tag === "a") {
      const href = node.hasAttribute("href") && httpUrl(node.getAttribute("href"), node.baseURI);
      if (!href) return children;
      attrs.href = href;
    } else if (tag === "img") {
      const src = httpUrl(node.getAttribute("src") ?? "", node.baseURI);
      if (!src) return [];
      const attrs = { src, alt: node.alt ?? "" };
      if (FORMULA_IMAGE.test(node.className)) {
        // Where the formula is also there as MathML, the image is a copy of it.
        if (node.closest(".mwe-math-element")?.querySelector("math")) return [];
        attrs.formula = true;
      }
      return [{ tag, attrs, children: [] }];
    } else if (tag === "td" || tag === "th") {
      for (const name of ["colspan", "rowspan"]) {
        if (/^\d{1,3}$/.test(node.getAttribute(name) ?? "")) attrs[name] = node.getAttribute(name);
      }
    } else if (tag === "ol" && /^-?\d{1,6}$/.test(node.getAttribute("start") ?? "")) {
      attrs.start = node.getAttribute("start");
    } else if (tag === "math" && node.getAttribute("display") === "block") {
      attrs.display = "block";
    }
    if (KEEP.has(tag) || MATH.has(tag)) return [{ tag, attrs, children }];
    if (AS_DIV.has(tag)) return [{ tag: "div", attrs, children }];
    // In the page itself, what an unknown element looks like says whether it's a block.
    if (live && !/^(inline|contents)/.test(getComputedStyle(node).display)) {
      return [{ tag: "div", attrs, children }];
    }
    return children;
  }

  function selected() {
    const selection = getSelection();
    if (!selection.rangeCount || normalize(selection.toString()).length < 40) return null;
    const children = [];
    for (let i = 0; i < selection.rangeCount; i++) {
      const range = selection.getRangeAt(i);
      const nodes = serialize(range.cloneContents(), false);
      // A selection within one paragraph or code block loses the element around it.
      let around = range.commonAncestorContainer;
      if (around.nodeType === Node.TEXT_NODE) around = around.parentElement;
      const pre = around?.closest("pre");
      children.push(pre ? { tag: "pre", attrs: {}, children: nodes } : {
        tag: "div",
        attrs: {},
        children: nodes,
      });
    }
    return { children, length: normalize(selection.toString()).length };
  }

  function article() {
    let parsed = null;
    const copy = document.cloneNode(true);
    // Readability removes what's hidden.
    for (const e of copy.querySelectorAll(".mwe-math-mathml-a11y")) e.removeAttribute("style");
    for (const e of copy.querySelectorAll(".mwe-math-element:has(math) img")) e.remove();
    try {
      parsed = new Readability(copy, { serializer: (el) => el }).parse();
    } catch (error) {
      console.debug("Searcher: Readability failed", error);
    }
    if (!parsed || !parsed.content || parsed.length < MIN_LENGTH) return null;
    return {
      title: parsed.title,
      dir: parsed.dir,
      children: serialize(parsed.content, false),
      length: parsed.length,
    };
  }

  // For pages which aren't articles, such as web apps: the main part as it's shown.
  function mainPart() {
    const candidates = [...document.querySelectorAll("article, main, [role=main]")];
    const root = candidates.find((e) => normalize(e.innerText ?? "").length >= MIN_LENGTH) ??
      document.body;
    if (!root) return null;
    const children = root === document.body
      ? [...root.childNodes].flatMap((n) => serialize(n, true))
      : serialize(root, true);
    return { children, length: normalize(root.innerText ?? "").length };
  }

  // The first few blocks on screen, so that focus mode can start at the same place.
  function onScreen() {
    const texts = [];
    for (const e of document.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, dd, td")) {
      const { top, bottom, height } = e.getBoundingClientRect();
      if (height === 0 || bottom < 40) continue;
      if (top > innerHeight) {
        if (texts.length > 0) break;
        continue;
      }
      const text = normalize(e.textContent).slice(0, 80);
      if (text.length >= 20) texts.push(text);
      if (texts.length === 8) break;
    }
    return texts;
  }

  const selection = selected();
  const found = selection ?? article() ?? mainPart();
  if (!found || found.length === 0) return null;
  return {
    title: document.title,
    dir: document.dir,
    ...found,
    isSelection: selection !== null,
    lang: document.documentElement.lang,
    at: selection || scrollY === 0 ? [] : onScreen(),
  };
})();
