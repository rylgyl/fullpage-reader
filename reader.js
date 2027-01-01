(() => {
  "use strict";

  const HOST_ID = "fullpage-reader-extension-host";
  const STYLE_LOCK_ID = "fullpage-reader-extension-body-lock";
  const IS_CHROME = /\b(?:Chrome|Chromium|Edg)\//.test(navigator.userAgent);
  let cleanupSelectionListener = null;

  // Toggle off if already active
  const existingHost = document.getElementById(HOST_ID);
  if (existingHost) {
    if (typeof existingHost.__fprCleanup === "function") {
      existingHost.__fprCleanup();
    } else {
      exitReaderView();
    }
    return;
  }

  function exitReaderView() {
    const host = document.getElementById(HOST_ID);
    if (host) host.remove();

    const lockStyle = document.getElementById(STYLE_LOCK_ID);
    if (lockStyle) lockStyle.remove();

    document.removeEventListener("keydown", onKeyDown, true);
    if (cleanupSelectionListener) {
      cleanupSelectionListener();
      cleanupSelectionListener = null;
    }
  }

  function onKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      exitReaderView();
    }
  }

  // ---------------------------------------------------------------------------
  // 1. Ad & clutter detection helpers
  // ---------------------------------------------------------------------------

  const AD_TOKEN_REGEX =
    /(^|[\s_-])(ad|ads|adv|advert|advertisement|adslot|adunit|adbox|adwrap|adbanner|adcontainer|adsense|adsbygoogle|dfp|gpt|doubleclick|taboola|outbrain|mgid|revcontent|sponsor|sponsored|promo|promoted|promotion|commercial|banner-ad|native-ad|billboard|leaderboard|skyscraper|interstitial|outstream|preroll|midroll)($|[\s_-])/i;

  const CLUTTER_TOKEN_REGEX =
    /(^|[\s_-])(sidebar|rail|related|recommended|more-stories|recirc|recirculation|newsletter|subscribe|subscription|signup|sign-up|social|share|sharing|follow-us|comments|comment-section|disqus|breadcrumb|breadcrumbs|cookie|consent|paywall|popup|modal|overlay|sticky-bar|floating-bar|toolbar|navbar|nav-bar|masthead|site-header|site-footer|footer-nav|trending|most-read|popular-posts|author-promo|toc-sidebar|pagination|adjacent|post-navigation|entry-navigation|article-links|read-next|next-post|prev-post|previous-post)($|[\s_-])/i;

  const AD_IFRAME_SRC_REGEX =
    /(doubleclick\.net|googlesyndication\.com|googleadservices\.com|adnxs\.com|amazon-adsystem\.com|taboola\.com|outbrain\.com|criteo\.|pubmatic\.|rubiconproject\.|openx\.|casalemedia\.|moatads\.|adsafeprotected\.|quantserve\.|scorecardresearch\.|mgid\.com|revcontent\.com|adservice\.|\/ads\/|\/adserver\/)/i;

  const ALLOWED_EMBED_SRC_REGEX =
    /(youtube\.com\/embed|youtube-nocookie\.com\/embed|player\.vimeo\.com|codepen\.io|codesandbox\.io)/i;

  const HARD_REMOVE_SELECTORS = [
    "script",
    "style",
    "link",
    "meta",
    "aside",
    "nav",
    "footer",
    "form",
    "button",
    "input",
    "select",
    "textarea",
    "ins.adsbygoogle",
    "[id^='google_ads']",
    "[id^='div-gpt-ad']",
    "[data-ad]",
    "[data-ad-slot]",
    "[data-ad-unit]",
    "[data-ad-client]",
    "[data-ad-region]",
    "[data-google-query-id]",
    "[data-testid*='ad' i]",
    "[aria-label='Advertisement' i]",
    "[aria-label='Sponsored' i]",
    "[role='complementary']",
    "[role='navigation']",
    "[role='banner']",
    "[role='contentinfo']",
    "[hidden]",
    ".adsbygoogle",
    ".taboola",
    ".outbrain"
  ];

  function getElementDescriptor(el) {
    const id = typeof el.id === "string" ? el.id : "";
    const className =
      typeof el.className === "string"
        ? el.className
        : el.getAttribute("class") || "";
    const role = el.getAttribute("role") || "";
    const ariaLabel = el.getAttribute("aria-label") || "";
    return `${id} ${className} ${role} ${ariaLabel}`;
  }

  function isLikelyAdOrClutter(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === "article" || tag === "main" || tag === "body" || tag === "html") {
      return false;
    }

    const descriptor = getElementDescriptor(el);
    if (AD_TOKEN_REGEX.test(descriptor)) return true;

    // For clutter tokens, avoid removing a wrapper that actually holds a lot of article text
    if (CLUTTER_TOKEN_REGEX.test(descriptor)) {
      const textLen = (el.textContent || "").trim().length;
      const pCount = el.querySelectorAll("p").length;
      if (textLen < 900 || pCount < 3) {
        return true;
      }
    }

    // Small standalone "Advertisement" / "Sponsored" labels
    const text = (el.textContent || "").trim();
    if (
      text.length > 0 &&
      text.length <= 30 &&
      /^(advertisement|sponsored|sponsored content|promoted|ad)$/i.test(text) &&
      !el.querySelector("img, picture, figure")
    ) {
      return true;
    }

    return false;
  }

  function isHiddenElement(el) {
    try {
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity) === 0
      ) {
        return true;
      }
    } catch (_) {
      // Ignore detached nodes
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // 2. Article detection & scoring
  // ---------------------------------------------------------------------------

  const POSITIVE_CANDIDATE_REGEX =
    /(article|post|entry|story|content|body|main|text|blog|markdown|prose)/i;

  function getLinkDensity(el) {
    const textLen = (el.textContent || "").trim().length;
    if (textLen === 0) return 1;
    let linkLen = 0;
    el.querySelectorAll("a").forEach((a) => {
      linkLen += (a.textContent || "").trim().length;
    });
    return linkLen / textLen;
  }

  function scoreCandidate(el) {
    if (!el || isHiddenElement(el)) return -Infinity;
    const descriptor = getElementDescriptor(el);
    if (AD_TOKEN_REGEX.test(descriptor)) return -1000;

    const paragraphs = Array.from(el.querySelectorAll("p"));
    let textScore = 0;
    let meaningfulParagraphs = 0;

    for (const p of paragraphs) {
      if (isHiddenElement(p)) continue;
      const text = (p.textContent || "").trim();
      if (text.length < 30) continue;
      meaningfulParagraphs++;
      textScore += Math.min(text.length, 600);
      // Reward prose punctuation
      textScore += (text.match(/[,.;:!?]/g) || []).length * 12;
    }

    if (meaningfulParagraphs === 0) {
      const rawText = (el.textContent || "").trim();
      if (rawText.length < 200) return -500;
      textScore += Math.min(rawText.length * 0.4, 800);
    }

    let score = textScore;
    const tag = el.tagName.toLowerCase();
    if (tag === "article") score += 450;
    else if (tag === "main") score += 250;

    if (el.getAttribute("itemprop") === "articleBody") score += 500;
    if (POSITIVE_CANDIDATE_REGEX.test(descriptor)) score += 180;
    if (CLUTTER_TOKEN_REGEX.test(descriptor)) score -= 400;

    // Reward presence of real images inside the article
    const images = el.querySelectorAll("img, picture, figure").length;
    score += Math.min(images * 40, 200);

    // Penalize high link density (menus, link lists, directory pages)
    const linkDensity = getLinkDensity(el);
    score *= 1 - Math.min(linkDensity, 0.85);

    return score;
  }

  function findMainArticleElement() {
    const preferredSelectors = [
      "[itemprop='articleBody']",
      "article",
      "[role='main'] article",
      "main article",
      ".post-content",
      ".entry-content",
      ".article-content",
      ".article-body",
      ".story-body",
      ".post-body",
      ".markdown-body",
      ".article",
      ".post",
      ".hentry",
      "main",
      "[role='main']"
    ];

    const candidates = new Set();
    for (const selector of preferredSelectors) {
      document.querySelectorAll(selector).forEach((el) => candidates.add(el));
    }

    // Also include parents of substantial paragraphs
    document.querySelectorAll("p").forEach((p) => {
      const text = (p.textContent || "").trim();
      if (text.length < 60) return;
      if (p.parentElement) candidates.add(p.parentElement);
      if (p.parentElement && p.parentElement.parentElement) {
        candidates.add(p.parentElement.parentElement);
      }
    });

    let bestEl = null;
    let bestScore = -Infinity;

    for (const candidate of candidates) {
      if (
        candidate === document.documentElement ||
        candidate === document.head
      ) {
        continue;
      }
      const s = scoreCandidate(candidate);
      if (s > bestScore) {
        bestScore = s;
        bestEl = candidate;
      }
    }

    return refineArticleRoot(bestEl || document.body);
  }

  function meaningfulParagraphTextLength(el) {
    let total = 0;
    el.querySelectorAll("p").forEach((p) => {
      const text = (p.textContent || "").trim();
      if (text.length >= 30) total += text.length;
    });
    return total;
  }

  function findArticleHeading() {
    return document.querySelector("article h1, main h1, h1");
  }

  function refineArticleRoot(bestEl) {
    const h1 = findArticleHeading();
    let root = bestEl || document.body;
    const rootTag = root.tagName ? root.tagName.toLowerCase() : "";

    // If scoring landed on a broad page shell, prefer a tighter article wrapper
    // that still holds the headline and nearly all of the body text.
    if (
      root === document.body ||
      rootTag === "main" ||
      root.getAttribute("role") === "main"
    ) {
      const rootLen = meaningfulParagraphTextLength(root);
      let bestShell = null;
      let bestShellLen = 0;
      root
        .querySelectorAll(
          "article, [role='article'], .article, .post, .hentry, .entry, .story"
        )
        .forEach((shell) => {
          if (shell === root || isHiddenElement(shell)) return;
          const len = meaningfulParagraphTextLength(shell);
          if (rootLen > 0 && len < rootLen * 0.75) return;
          if (h1 && root.contains(h1) && !shell.contains(h1)) return;
          if (
            !bestShell ||
            len > bestShellLen + 40 ||
            (Math.abs(len - bestShellLen) <= 40 &&
              (shell.textContent || "").length <
                (bestShell.textContent || "").length)
          ) {
            bestShell = shell;
            bestShellLen = len;
          }
        });
      if (bestShell) root = bestShell;
    }

    // Body-only containers often omit a sibling header with the title, byline,
    // date, and hero image. Expand to the nearest wrapper that includes both.
    if (h1 && !root.contains(h1)) {
      let ancestor = root.parentElement;
      while (
        ancestor &&
        ancestor !== document.body &&
        ancestor !== document.documentElement
      ) {
        if (ancestor.contains(h1) && ancestor.contains(root)) {
          const extra =
            (ancestor.textContent || "").trim().length -
            (root.textContent || "").trim().length;
          if (extra < 2500 && getLinkDensity(ancestor) < 0.45) {
            root = ancestor;
            break;
          }
        }
        ancestor = ancestor.parentElement;
      }
    }

    return root;
  }

  // ---------------------------------------------------------------------------
  // 3. Extract original website typography & colors
  // ---------------------------------------------------------------------------

  function isTransparentColor(color) {
    if (!color) return true;
    const c = color.trim().toLowerCase();
    if (c === "transparent") return true;
    const match = c.match(/^rgba?\(([^)]+)\)$/);
    if (!match) return false;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length >= 4 && parseFloat(parts[3]) === 0) return true;
    return false;
  }

  function findEffectiveBackground(el) {
    let curr = el;
    while (curr && curr.nodeType === Node.ELEMENT_NODE) {
      const bg = window.getComputedStyle(curr).backgroundColor;
      if (!isTransparentColor(bg)) return bg;
      curr = curr.parentElement;
    }
    const htmlBg = window.getComputedStyle(document.documentElement).backgroundColor;
    if (!isTransparentColor(htmlBg)) return htmlBg;
    return "#ffffff";
  }

  function parseRgb(colorStr) {
    const match = (colorStr || "").match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
    if (!match) return null;
    return {
      r: parseInt(match[1], 10),
      g: parseInt(match[2], 10),
      b: parseInt(match[3], 10)
    };
  }

  function isDarkColor(colorStr) {
    const rgb = parseRgb(colorStr);
    if (!rgb) return false;
    const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
    return luminance < 0.45;
  }

  function pickRepresentativeParagraph(articleEl) {
    const paragraphs = Array.from(articleEl.querySelectorAll("p")).filter(
      (p) => !isHiddenElement(p) && (p.textContent || "").trim().length >= 50
    );
    if (paragraphs.length > 0) {
      // Pick the median-length substantial paragraph to avoid lead drop-caps or tiny captions
      paragraphs.sort(
        (a, b) =>
          (b.textContent || "").trim().length -
          (a.textContent || "").trim().length
      );
      return paragraphs[Math.min(1, paragraphs.length - 1)];
    }
    return articleEl;
  }

  function extractSiteTypography(articleEl) {
    const sampleP = pickRepresentativeParagraph(articleEl);
    const pStyle = window.getComputedStyle(sampleP);

    const h1El =
      articleEl.querySelector("h1") ||
      document.querySelector("article h1, main h1, h1");
    const h2El = articleEl.querySelector("h2") || document.querySelector("h2");
    const h3El = articleEl.querySelector("h3") || document.querySelector("h3");
    const linkEl = articleEl.querySelector("p a, a");
    const codeEl = articleEl.querySelector("pre code, code");

    const h1Style = h1El ? window.getComputedStyle(h1El) : null;
    const h2Style = h2El ? window.getComputedStyle(h2El) : null;
    const h3Style = h3El ? window.getComputedStyle(h3El) : null;
    const linkStyle = linkEl ? window.getComputedStyle(linkEl) : null;
    const codeStyle = codeEl ? window.getComputedStyle(codeEl) : null;

    const backgroundColor = findEffectiveBackground(sampleP);
    const dark = isDarkColor(backgroundColor);

    const baseFontSize = pStyle.fontSize || "18px";
    const baseLineHeight =
      pStyle.lineHeight && pStyle.lineHeight !== "normal"
        ? pStyle.lineHeight
        : "1.65";

    return {
      fontFamily: pStyle.fontFamily || "system-ui, -apple-system, sans-serif",
      fontSize: baseFontSize,
      lineHeight: baseLineHeight,
      fontWeight: pStyle.fontWeight || "400",
      fontStyle: pStyle.fontStyle || "normal",
      letterSpacing: pStyle.letterSpacing || "normal",
      textColor: pStyle.color || (dark ? "#e8e8e8" : "#1a1a1a"),
      backgroundColor,
      isDark: dark,
      headingFontFamily:
        (h1Style && h1Style.fontFamily) ||
        pStyle.fontFamily ||
        "system-ui, -apple-system, sans-serif",
      h1Size: (h1Style && h1Style.fontSize) || "2em",
      h1Weight: (h1Style && h1Style.fontWeight) || "700",
      h1Style: (h1Style && h1Style.fontStyle) || "normal",
      h1LetterSpacing: (h1Style && h1Style.letterSpacing) || "normal",
      h1TextTransform: (h1Style && h1Style.textTransform) || "none",
      h1LineHeight:
        (h1Style && h1Style.lineHeight !== "normal" && h1Style.lineHeight) ||
        "1.2",
      h2Size: (h2Style && h2Style.fontSize) || "1.5em",
      h2Weight: (h2Style && h2Style.fontWeight) || "700",
      h3Size: (h3Style && h3Style.fontSize) || "1.25em",
      h3Weight: (h3Style && h3Style.fontWeight) || "600",
      linkColor:
        (linkStyle && linkStyle.color) || (dark ? "#7ab7ff" : "#0b57d0"),
      codeFontFamily:
        (codeStyle && codeStyle.fontFamily) ||
        "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    };
  }

  const TYPO_TAGS = new Set([
    "p", "span", "strong", "b", "em", "i", "u", "s", "del", "ins", "mark",
    "small", "sub", "sup", "a", "h1", "h2", "h3", "h4", "h5", "h6",
    "blockquote", "figcaption", "li", "dt", "dd", "th", "td", "code", "pre",
    "cite", "q", "abbr", "time", "div", "header", "section", "figure"
  ]);

  let capturedDropCapCss = [];

  function walkPairedElements(origNode, cloneNode, visit) {
    if (
      !origNode ||
      !cloneNode ||
      origNode.nodeType !== Node.ELEMENT_NODE ||
      cloneNode.nodeType !== Node.ELEMENT_NODE
    ) {
      return;
    }
    visit(origNode, cloneNode);
    const origChildren = origNode.children;
    const cloneChildren = cloneNode.children;
    const len = Math.min(origChildren.length, cloneChildren.length);
    for (let i = 0; i < len; i++) {
      walkPairedElements(origChildren[i], cloneChildren[i], visit);
    }
  }

  function isDecorativeRuleElement(orig) {
    if (!orig || orig.nodeType !== Node.ELEMENT_NODE) return false;
    if ((orig.textContent || "").trim()) return false;
    if (orig.querySelector("img, picture, svg, video, iframe, canvas")) return false;
    try {
      const rect = orig.getBoundingClientRect();
      if (rect.width < 40 || rect.height <= 0 || rect.height > 8) return false;
      const cs = window.getComputedStyle(orig);
      const bg = cs.backgroundColor;
      const borderTop = parseFloat(cs.borderTopWidth) || 0;
      const borderBottom = parseFloat(cs.borderBottomWidth) || 0;
      return !isTransparentColor(bg) || borderTop > 0 || borderBottom > 0;
    } catch (_) {
      return false;
    }
  }

  function ruleColorFromStyle(cs) {
    if (!isTransparentColor(cs.backgroundColor)) return cs.backgroundColor;
    if ((parseFloat(cs.borderTopWidth) || 0) > 0) return cs.borderTopColor;
    if ((parseFloat(cs.borderBottomWidth) || 0) > 0) return cs.borderBottomColor;
    return "rgba(0, 0, 0, 0.12)";
  }

  function preserveCenteredIconWrappers(origRoot, cloneRoot) {
    walkPairedElements(origRoot, cloneRoot, (orig, clone) => {
      if ((orig.textContent || "").trim()) return;
      const svg = orig.querySelector(":scope > svg");
      if (!svg) return;
      try {
        const cs = window.getComputedStyle(orig);
        const display = cs.display || "";
        if (
          display.includes("flex") &&
          (cs.justifyContent === "center" || cs.alignItems === "center")
        ) {
          const existing = clone.getAttribute("data-fpr-typo");
          const centered =
            "display: flex; justify-content: center; align-items: center; margin: 1.35em 0;";
          clone.setAttribute(
            "data-fpr-typo",
            existing ? `${existing}; ${centered}` : centered
          );
        }
      } catch (_) {
        // Ignore unmeasurable wrappers
      }
    });
  }

  function preserveDecorativeRules(origRoot, cloneRoot) {
    const replacements = [];
    walkPairedElements(origRoot, cloneRoot, (orig, clone) => {
      if (!isDecorativeRuleElement(orig)) return;
      const cs = window.getComputedStyle(orig);
      replacements.push({
        clone,
        color: ruleColorFromStyle(cs),
        marginTop: cs.marginTop,
        marginBottom: cs.marginBottom
      });
    });

    for (const item of replacements) {
      if (!item.clone.parentNode) continue;
      const hr = document.createElement("hr");
      hr.className = "fpr-rule";
      hr.setAttribute(
        "style",
        `border: 0; border-top: 1px solid ${item.color}; margin: ${item.marginTop || "1.5em"} 0 ${item.marginBottom || "1.5em"} 0;`
      );
      item.clone.replaceWith(hr);
    }
  }

  function isDropCapParagraph(orig) {
    if (!orig || orig.tagName.toLowerCase() !== "p") return false;
    try {
      const base = window.getComputedStyle(orig);
      const fl = window.getComputedStyle(orig, "::first-letter");
      const baseSize = parseFloat(base.fontSize) || 16;
      const flSize = parseFloat(fl.fontSize) || baseSize;
      const initialLetter = (
        fl.getPropertyValue("initial-letter") ||
        fl.initialLetter ||
        ""
      )
        .trim()
        .toLowerCase();
      if (initialLetter && initialLetter !== "normal" && initialLetter !== "none") {
        return true;
      }
      if (flSize >= baseSize * 1.8) return true;
      if (fl.float === "left" && flSize >= baseSize * 1.5) return true;
    } catch (_) {
      // Ignore unmeasurable nodes
    }
    return false;
  }

  function captureDropCaps(origRoot, cloneRoot) {
    capturedDropCapCss = [];
    let index = 0;
    walkPairedElements(origRoot, cloneRoot, (orig, clone) => {
      if (!isDropCapParagraph(orig)) return;
      const fl = window.getComputedStyle(orig, "::first-letter");
      const className = `fpr-dropcap-${index++}`;
      clone.classList.add("fpr-dropcap", className);

      const decls = [];
      const initialLetter = fl.getPropertyValue("initial-letter");
      const webkitInitial = fl.getPropertyValue("-webkit-initial-letter");
      if (initialLetter && initialLetter !== "normal") {
        decls.push(`initial-letter: ${initialLetter}`);
      }
      if (webkitInitial && webkitInitial !== "normal") {
        decls.push(`-webkit-initial-letter: ${webkitInitial}`);
      }
      if (fl.fontSize) decls.push(`font-size: ${fl.fontSize}`);
      if (fl.fontWeight) decls.push(`font-weight: ${fl.fontWeight}`);
      if (fl.fontFamily) decls.push(`font-family: ${fl.fontFamily}`);
      if (fl.lineHeight && fl.lineHeight !== "normal") {
        decls.push(`line-height: ${fl.lineHeight}`);
      }
      if (fl.float && fl.float !== "none") decls.push(`float: ${fl.float}`);
      if (fl.paddingRight && fl.paddingRight !== "0px") {
        decls.push(`padding-right: ${fl.paddingRight}`);
      }
      if (fl.marginRight && fl.marginRight !== "0px") {
        decls.push(`margin-right: ${fl.marginRight}`);
      }
      if (fl.color) decls.push(`color: ${fl.color}`);
      capturedDropCapCss.push(
        `.fpr-content .${className}::first-letter { ${decls.join("; ")}; }`
      );
    });
  }

  function snapshotQuoteStyles(origRoot, cloneRoot) {
    walkPairedElements(origRoot, cloneRoot, (orig, clone) => {
      const tag = orig.tagName.toLowerCase();
      if (tag !== "blockquote" && tag !== "figure") return;
      if (tag === "figure" && !orig.querySelector("blockquote")) return;
      try {
        const cs = window.getComputedStyle(orig);
        const decls = [];
        if (cs.borderLeftWidth && parseFloat(cs.borderLeftWidth) > 0) {
          decls.push(
            `border-left: ${cs.borderLeftWidth} ${cs.borderLeftStyle} ${cs.borderLeftColor}`
          );
        } else {
          decls.push("border-left: 0");
        }
        if (!isTransparentColor(cs.backgroundColor)) {
          decls.push(`background: ${cs.backgroundColor}`);
        } else {
          decls.push("background: transparent");
        }
        decls.push(`padding: ${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`);
        decls.push(`margin: ${cs.marginTop} ${cs.marginRight} ${cs.marginBottom} ${cs.marginLeft}`);
        if (cs.fontStyle && cs.fontStyle !== "normal") {
          decls.push(`font-style: ${cs.fontStyle}`);
        }
        if (cs.borderRadius && cs.borderRadius !== "0px") {
          decls.push(`border-radius: ${cs.borderRadius}`);
        } else {
          decls.push("border-radius: 0");
        }
        clone.setAttribute("data-fpr-quote", decls.join("; "));
      } catch (_) {
        // Ignore unmeasurable quotes
      }
    });
  }

  function snapshotElementTypography(origRoot, cloneRoot, baseTypo) {
    const baseSizePx = parseFloat(baseTypo.fontSize) || 16;
    const baseWeightNum = parseInt(baseTypo.fontWeight, 10) || 400;

    function walk(origNode, cloneNode, parentSizePx, parentWeightNum, parentFontFamily) {
      if (
        !origNode ||
        !cloneNode ||
        origNode.nodeType !== Node.ELEMENT_NODE ||
        cloneNode.nodeType !== Node.ELEMENT_NODE
      ) {
        return;
      }

      const tag = origNode.tagName.toLowerCase();
      let currSizePx = parentSizePx;
      let currWeightNum = parentWeightNum;
      let currFontFamily = parentFontFamily;

      if (TYPO_TAGS.has(tag)) {
        try {
          const cs = window.getComputedStyle(origNode);
          const decls = [];

          const sizePx = parseFloat(cs.fontSize);
          const weightNum = parseInt(cs.fontWeight, 10) || 400;
          const fontFamily = cs.fontFamily || "";

          // Preserve font family when it differs from parent/base
          if (fontFamily && fontFamily !== parentFontFamily) {
            decls.push(`font-family: ${fontFamily}`);
            currFontFamily = fontFamily;
          }

          // Preserve font size on headings or when it differs from parent
          const isHeading = /^h[1-6]$/.test(tag);
          if (
            !Number.isNaN(sizePx) &&
            sizePx >= 8 &&
            (isHeading || Math.abs(sizePx - parentSizePx) >= 0.5)
          ) {
            decls.push(`font-size: ${cs.fontSize}`);
            currSizePx = sizePx;
            if (cs.lineHeight && cs.lineHeight !== "normal") {
              decls.push(`line-height: ${cs.lineHeight}`);
            }
          }

          // Preserve bolding / font weight differences (e.g., CSS-class bold spans, light subheads)
          if (weightNum !== parentWeightNum) {
            decls.push(`font-weight: ${cs.fontWeight}`);
            currWeightNum = weightNum;
          }

          // Preserve italics / oblique
          if (cs.fontStyle && cs.fontStyle !== "normal") {
            decls.push(`font-style: ${cs.fontStyle}`);
          }

          // Preserve underline / strikethrough on non-link elements
          const decoLine = cs.textDecorationLine || "";
          if (
            tag !== "a" &&
            decoLine &&
            decoLine !== "none" &&
            (decoLine.includes("underline") || decoLine.includes("line-through"))
          ) {
            decls.push(`text-decoration-line: ${decoLine}`);
          }

          // Preserve small-caps / text-transform / custom letter-spacing
          if (cs.fontVariantCaps && cs.fontVariantCaps !== "normal") {
            decls.push(`font-variant-caps: ${cs.fontVariantCaps}`);
          }
          if (cs.textTransform && cs.textTransform !== "none") {
            decls.push(`text-transform: ${cs.textTransform}`);
          }
          if (
            cs.letterSpacing &&
            cs.letterSpacing !== "normal" &&
            cs.letterSpacing !== baseTypo.letterSpacing
          ) {
            decls.push(`letter-spacing: ${cs.letterSpacing}`);
          }
          if (
            cs.textAlign &&
            cs.textAlign !== "start" &&
            cs.textAlign !== "left" &&
            (isHeading ||
              tag === "figcaption" ||
              tag === "p" ||
              tag === "div" ||
              tag === "header" ||
              tag === "blockquote" ||
              tag === "cite")
          ) {
            decls.push(`text-align: ${cs.textAlign}`);
          }

          // Keep distinctive colors such as kickers, captions, and bylines
          if (cs.color && tag !== "a") {
            try {
              const parentColor = origNode.parentElement
                ? window.getComputedStyle(origNode.parentElement).color
                : baseTypo.textColor;
              if (cs.color !== parentColor) {
                decls.push(`color: ${cs.color}`);
              }
            } catch (_) {
              // Ignore parent color lookup failures
            }
          }

          if (decls.length > 0) {
            cloneNode.setAttribute("data-fpr-typo", decls.join("; "));
          }
        } catch (_) {
          // Ignore detached or unmeasurable nodes
        }
      }

      const origChildren = origNode.children;
      const cloneChildren = cloneNode.children;
      const len = Math.min(origChildren.length, cloneChildren.length);
      for (let i = 0; i < len; i++) {
        walk(
          origChildren[i],
          cloneChildren[i],
          currSizePx,
          currWeightNum,
          currFontFamily
        );
      }
    }

    walk(origRoot, cloneRoot, baseSizePx, baseWeightNum, baseTypo.fontFamily);
  }

  // ---------------------------------------------------------------------------
  // 4. Clean cloned article content while preserving images
  // ---------------------------------------------------------------------------

  function resolveUrl(url) {
    if (!url) return "";
    try {
      return new URL(url, document.baseURI).href;
    } catch (_) {
      return url;
    }
  }

  function recoverLazyImages(root) {
    // Recover images hidden inside <noscript> blocks (common on Medium, WordPress, news sites)
    root.querySelectorAll("noscript").forEach((noscript) => {
      const html = noscript.textContent || noscript.innerHTML || "";
      if (!/<img\b/i.test(html)) return;
      try {
        const parsed = new DOMParser().parseFromString(html, "text/html");
        const img = parsed.querySelector("img");
        if (img) {
          noscript.replaceWith(document.importNode(img, true));
        }
      } catch (_) {
        // Ignore pages where parsing is restricted
      }
    });

    // Promote lazy-loading attributes to real src / srcset
    const lazySrcAttrs = [
      "data-src",
      "data-original",
      "data-lazy-src",
      "data-url",
      "data-hi-res-src",
      "data-actualsrc",
      "data-image"
    ];
    const lazySrcsetAttrs = ["data-srcset", "data-lazy-srcset"];

    root.querySelectorAll("img").forEach((img) => {
      const currentSrc = img.getAttribute("src") || "";
      const isPlaceholder =
        !currentSrc ||
        currentSrc.startsWith("data:image/gif") ||
        currentSrc.startsWith("data:image/svg+xml") ||
        /placeholder|blank\.|spacer\.|1x1/i.test(currentSrc);

      if (isPlaceholder) {
        for (const attr of lazySrcAttrs) {
          const val = img.getAttribute(attr);
          if (val && !val.startsWith("data:image/gif")) {
            img.setAttribute("src", resolveUrl(val));
            break;
          }
        }
      } else {
        img.setAttribute("src", resolveUrl(currentSrc));
      }

      if (!img.getAttribute("srcset")) {
        for (const attr of lazySrcsetAttrs) {
          const val = img.getAttribute(attr);
          if (val) {
            img.setAttribute("srcset", val);
            break;
          }
        }
      }

      // Ensure eager loading in reader view
      img.setAttribute("loading", "eager");
      img.removeAttribute("decoding");
    });

    root.querySelectorAll("picture source").forEach((source) => {
      if (!source.getAttribute("srcset")) {
        const lazy = source.getAttribute("data-srcset");
        if (lazy) source.setAttribute("srcset", lazy);
      }
    });
  }

  function isTrackingPixel(img) {
    const src = (img.getAttribute("src") || "").toLowerCase();
    if (
      /(pixel|beacon|track|analytics|doubleclick|scorecardresearch|quantserve|facebook\.com\/tr)/i.test(
        src
      )
    ) {
      return true;
    }
    const w = parseInt(img.getAttribute("width") || "", 10);
    const h = parseInt(img.getAttribute("height") || "", 10);
    if ((w > 0 && w <= 2) || (h > 0 && h <= 2)) {
      return true;
    }
    return false;
  }

  function cleanClonedContent(clone) {
    // 1. Recover lazy images before stripping <noscript>
    recoverLazyImages(clone);

    // 2. Remove definitely unwanted tags and ad selectors
    clone.querySelectorAll(HARD_REMOVE_SELECTORS.join(",")).forEach((el) => {
      el.remove();
    });
    clone.querySelectorAll("noscript").forEach((el) => el.remove());

    // 3. Filter iframes: strip ad iframes, keep legitimate video/code embeds
    clone.querySelectorAll("iframe").forEach((iframe) => {
      const src = iframe.getAttribute("src") || "";
      if (
        !src ||
        AD_IFRAME_SRC_REGEX.test(src) ||
        !ALLOWED_EMBED_SRC_REGEX.test(src)
      ) {
        iframe.remove();
      } else {
        iframe.removeAttribute("width");
        iframe.removeAttribute("height");
        iframe.setAttribute("class", "fpr-embed");
      }
    });

    // 4. Remove ad/clutter elements by id/class/role heuristics.
    // The clone is detached, so isConnected is always false; skip nodes that
    // were already removed with an ancestor instead.
    const allElements = Array.from(clone.querySelectorAll("*"));
    for (const el of allElements) {
      if (!clone.contains(el)) continue;
      if (isLikelyAdOrClutter(el)) {
        el.remove();
      }
    }

    // 5. Remove tracking pixels and broken empty images
    clone.querySelectorAll("img").forEach((img) => {
      const src = img.getAttribute("src") || "";
      const srcset = img.getAttribute("srcset") || "";
      if ((!src && !srcset) || isTrackingPixel(img)) {
        img.remove();
      }
    });

    // 6. Strip layout-breaking inline styles, classes, and fixed dimensions
    clone.querySelectorAll("*").forEach((el) => {
      const tag = el.tagName.toLowerCase();

      // Resolve relative links so they still work cleanly
      if (tag === "a" && el.getAttribute("href")) {
        el.setAttribute("href", resolveUrl(el.getAttribute("href")));
      }

      // Remove fixed dimensions on media/containers so content fills the page,
      // while restoring any captured typographic styles (font, size, bold, italic, etc.).
      // Keep SVG geometry intact: clipPath <rect> width/height and other SVG
      // presentation attributes are required for icons and decorative dividers.
      const inSvg = tag === "svg" || Boolean(el.closest("svg"));
      if (!inSvg) {
        const preservedTypo = el.getAttribute("data-fpr-typo");
        const preservedQuote = el.getAttribute("data-fpr-quote");
        el.removeAttribute("style");
        el.removeAttribute("width");
        el.removeAttribute("height");
        el.removeAttribute("align");
        const restored = [preservedTypo, preservedQuote].filter(Boolean).join("; ");
        if (restored) {
          el.setAttribute("style", restored);
        }
        el.removeAttribute("data-fpr-typo");
        el.removeAttribute("data-fpr-quote");
      }

      // Remove event handlers
      for (const attr of Array.from(el.attributes)) {
        if (attr.name.toLowerCase().startsWith("on")) {
          el.removeAttribute(attr.name);
        }
      }
    });

    // 7. Prune empty containers left behind after ad removal (bottom-up)
    const containers = Array.from(
      clone.querySelectorAll("div, section, span, p, figure")
    ).reverse();
    for (const el of containers) {
      const hasMedia = el.querySelector("img, picture, video, svg, iframe, hr");
      const hasText = (el.textContent || "").trim().length > 0;
      if (!hasMedia && !hasText) {
        el.remove();
      }
    }

    return clone;
  }

  function extractTitle(articleEl) {
    const h1InArticle = articleEl.querySelector("h1");
    if (h1InArticle && (h1InArticle.textContent || "").trim()) {
      return {
        text: h1InArticle.textContent.trim(),
        alreadyInArticle: true
      };
    }

    const docH1 = document.querySelector("article h1, main h1, h1");
    if (docH1 && (docH1.textContent || "").trim()) {
      return {
        text: docH1.textContent.trim(),
        alreadyInArticle: false
      };
    }

    const ogTitle = document.querySelector("meta[property='og:title']");
    if (ogTitle && ogTitle.content) {
      return { text: ogTitle.content.trim(), alreadyInArticle: false };
    }

    return { text: document.title || "", alreadyInArticle: false };
  }

  function extractLeadImage(articleEl) {
    // If the article already contains an image near the top, don't duplicate it
    if (articleEl.querySelector("img, picture")) return null;

    // Look for a hero image in og:image if the article body had none
    const ogImg = document.querySelector("meta[property='og:image']");
    if (ogImg && ogImg.content) {
      const img = document.createElement("img");
      img.src = resolveUrl(ogImg.content);
      img.alt = "";
      return img;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 5. Render isolated full-page Reader View inside Shadow DOM
  // ---------------------------------------------------------------------------

  function buildReaderView() {
    const articleEl = findMainArticleElement();
    const typo = extractSiteTypography(articleEl);
    const titleInfo = extractTitle(articleEl);
    const leadImg = extractLeadImage(articleEl);

    const rawClone = articleEl.cloneNode(true);
    snapshotElementTypography(articleEl, rawClone, typo);
    snapshotQuoteStyles(articleEl, rawClone);
    captureDropCaps(articleEl, rawClone);
    preserveCenteredIconWrappers(articleEl, rawClone);
    preserveDecorativeRules(articleEl, rawClone);
    const clonedArticle = cleanClonedContent(rawClone);

    // Hide underlying page scrollbars on screen, and swap to clean multi-page
    // Letter printing when printing (Cmd+P)
    const lockStyle = document.createElement("style");
    lockStyle.id = STYLE_LOCK_ID;
    lockStyle.textContent = `
      @page {
        size: letter;
        margin: 0.5in;
      }

      @media screen {
        html, body {
          overflow: hidden !important;
        }

        #${HOST_ID} {
          position: fixed !important;
          inset: 0 !important;
          z-index: 2147483647 !important;
          width: 100vw !important;
          height: 100vh !important;
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          display: block !important;
        }
      }

      @media print {
        html, body {
          display: block !important;
          position: static !important;
          width: auto !important;
          max-width: none !important;
          height: auto !important;
          min-height: 0 !important;
          margin: 0 !important;
          padding: 0 !important;
          overflow: visible !important;
          background: #ffffff !important;
          background-image: none !important;
        }

        body > :not(#${HOST_ID}) {
          display: none !important;
        }

        #${HOST_ID} {
          position: static !important;
          inset: auto !important;
          width: 100% !important;
          height: auto !important;
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          overflow: visible !important;
          display: block !important;
        }
      }
    `;
    (document.head || document.documentElement).appendChild(lockStyle);

    // Mount Shadow DOM host inside document.body so Safari includes it when printing
    const host = document.createElement("div");
    host.id = HOST_ID;

    const shadow = host.attachShadow({ mode: "open" });

    const borderColor = typo.isDark
      ? "rgba(255, 255, 255, 0.14)"
      : "rgba(0, 0, 0, 0.12)";
    const subtleBg = typo.isDark
      ? "rgba(255, 255, 255, 0.06)"
      : "rgba(0, 0, 0, 0.04)";
    const toolbarBg = typo.isDark
      ? "rgba(28, 28, 30, 0.88)"
      : "rgba(255, 255, 255, 0.90)";

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        display: block;
      }

      @media screen {
        :host {
          width: 100vw;
          height: 100vh;
        }
      }

      * {
        box-sizing: border-box;
      }

      .fpr-viewport {
        width: 100%;
        height: 100%;
        overflow-y: auto;
        overflow-x: hidden;
        background: ${typo.backgroundColor};
        color: ${typo.textColor};
        font-family: ${typo.fontFamily};
        font-size: ${typo.fontSize};
        line-height: ${typo.lineHeight};
        font-weight: ${typo.fontWeight};
        letter-spacing: ${typo.letterSpacing};
        -webkit-font-smoothing: antialiased;
        text-rendering: optimizeLegibility;
      }

      .fpr-toolbar {
        position: fixed;
        top: 14px;
        right: 20px;
        z-index: 10;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 999px;
        background: ${toolbarBg};
        border: 1px solid ${borderColor};
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        box-shadow: 0 4px 18px rgba(0, 0, 0, 0.12);
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        line-height: 1;
        opacity: 0.35;
        transition: opacity 0.2s ease;
      }

      .fpr-toolbar:hover,
      .fpr-toolbar:focus-within {
        opacity: 1;
      }

      .fpr-btn {
        appearance: none;
        border: 0;
        background: transparent;
        color: ${typo.textColor};
        font-family: inherit;
        font-size: 13px;
        font-weight: 500;
        padding: 6px 11px;
        border-radius: 999px;
        cursor: pointer;
        transition: background 0.15s ease;
      }

      .fpr-btn:hover {
        background: ${subtleBg};
      }

      .fpr-btn[aria-pressed="true"] {
        background: ${subtleBg};
        font-weight: 600;
      }

      .fpr-btn:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }

      .fpr-btn:disabled:hover {
        background: transparent;
      }

      .fpr-selection-container {
        display: none;
      }

      .fpr-divider {
        width: 1px;
        height: 16px;
        background: ${borderColor};
      }

      .fpr-container {
        width: 100%;
        max-width: 8.5in;
        margin: 0 auto;
        padding: 0.5in;
      }

      .fpr-container.fpr-full-width {
        max-width: none;
        padding: clamp(28px, 4vw, 56px) clamp(24px, 4vw, 64px) 96px;
      }

      .fpr-header {
        margin-bottom: 1.5em;
        padding-bottom: 1em;
        border-bottom: 1px solid ${borderColor};
      }

      .fpr-title {
        font-family: ${typo.headingFontFamily};
        font-size: ${typo.h1Size};
        font-weight: ${typo.h1Weight};
        font-style: ${typo.h1Style};
        letter-spacing: ${typo.h1LetterSpacing};
        text-transform: ${typo.h1TextTransform};
        line-height: ${typo.h1LineHeight};
        margin: 0 0 0.35em 0;
      }

      .fpr-meta {
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
        font-size: 0.78em;
        opacity: 0.65;
      }

      /* Full-page article flow */
      .fpr-content {
        width: 100%;
      }

      .fpr-content h1 {
        font-family: ${typo.headingFontFamily};
        font-size: ${typo.h1Size};
        font-weight: ${typo.h1Weight};
        line-height: ${typo.h1LineHeight};
        margin: 0 0 0.6em 0;
      }

      .fpr-content h2 {
        font-family: ${typo.headingFontFamily};
        font-size: ${typo.h2Size};
        font-weight: ${typo.h2Weight};
        line-height: 1.3;
        margin: 1.5em 0 0.55em 0;
      }

      .fpr-content h3,
      .fpr-content h4,
      .fpr-content h5,
      .fpr-content h6 {
        font-family: ${typo.headingFontFamily};
        font-size: ${typo.h3Size};
        font-weight: ${typo.h3Weight};
        line-height: 1.35;
        margin: 1.3em 0 0.45em 0;
      }

      .fpr-content p {
        margin: 0 0 1.1em 0;
      }

      .fpr-content a {
        color: ${typo.linkColor};
        text-decoration: underline;
        text-underline-offset: 2px;
      }

      .fpr-content ul,
      .fpr-content ol {
        margin: 0 0 1.15em 0;
        padding-left: 1.5em;
      }

      .fpr-content li {
        margin-bottom: 0.4em;
      }

      .fpr-content blockquote {
        margin: 1.3em 0;
        padding: 0.75em 1.25em;
        border-left: 4px solid ${borderColor};
        background: ${subtleBg};
        border-radius: 0 6px 6px 0;
      }

      .fpr-content hr.fpr-rule {
        border: 0;
        border-top: 1px solid ${borderColor};
        margin: 1.75em 0;
      }

      .fpr-content svg {
        display: inline-block;
        max-width: 100%;
        height: auto;
        overflow: visible;
      }

      .fpr-content .divider svg,
      .fpr-content p + svg {
        display: block;
        margin: 1.35em auto;
      }

      .fpr-content blockquote p:last-child {
        margin-bottom: 0;
      }

      .fpr-content pre {
        margin: 1.3em 0;
        padding: 1em 1.2em;
        background: ${subtleBg};
        border: 1px solid ${borderColor};
        border-radius: 8px;
        overflow-x: auto;
        font-family: ${typo.codeFontFamily};
        font-size: 0.88em;
        line-height: 1.5;
      }

      .fpr-content code {
        font-family: ${typo.codeFontFamily};
        font-size: 0.9em;
        background: ${subtleBg};
        padding: 0.12em 0.35em;
        border-radius: 4px;
      }

      .fpr-content pre code {
        background: transparent;
        padding: 0;
      }

      .fpr-content figure {
        margin: 1.5em 0;
        width: 100%;
      }

      .fpr-content figcaption {
        margin-top: 0.5em;
        font-size: 0.85em;
        line-height: 1.45;
        opacity: 0.75;
      }

      .fpr-content img,
      .fpr-content picture img,
      .fpr-content video {
        display: block;
        max-width: 100%;
        height: auto;
        margin: 1.25em auto;
        border-radius: 6px;
      }

      .fpr-content figure img {
        margin: 0 auto;
      }

      .fpr-content table {
        width: 100%;
        border-collapse: collapse;
        margin: 1.4em 0;
        font-size: 0.92em;
      }

      .fpr-content th,
      .fpr-content td {
        padding: 0.6em 0.8em;
        border: 1px solid ${borderColor};
        text-align: left;
      }

      .fpr-content th {
        background: ${subtleBg};
      }

      .fpr-content hr {
        border: 0;
        border-top: 1px solid ${borderColor};
        margin: 2em 0;
      }

      .fpr-content .fpr-embed {
        display: block;
        width: 100%;
        aspect-ratio: 16 / 9;
        border: 0;
        border-radius: 8px;
        margin: 1.5em 0;
      }

      .fpr-content strong,
      .fpr-content b {
        font-weight: 700;
      }

      .fpr-content em,
      .fpr-content i {
        font-style: italic;
      }

      @media print {
        @page {
          size: letter;
          margin: 0.5in;
        }

        :host {
          width: 100% !important;
          height: auto !important;
        }

        .fpr-toolbar {
          display: none !important;
        }

        .fpr-viewport {
          height: auto !important;
          overflow: visible !important;
          background: #ffffff !important;
          color: ${typo.isDark ? "#111111" : typo.textColor} !important;
        }

        .fpr-container,
        .fpr-container.fpr-full-width {
          width: 100% !important;
          max-width: none !important;
          margin: 0 !important;
          padding: 0 !important;
        }

        .fpr-content h1,
        .fpr-content h2,
        .fpr-content h3,
        .fpr-content h4,
        .fpr-content h5,
        .fpr-content h6 {
          break-after: avoid;
          page-break-after: avoid;
        }

        .fpr-content p {
          orphans: 3;
          widows: 3;
        }

        .fpr-content figure,
        .fpr-content img,
        .fpr-content pre,
        .fpr-content blockquote,
        .fpr-content table,
        .fpr-content tr {
          break-inside: avoid;
          page-break-inside: avoid;
        }

        .fpr-content img,
        .fpr-content picture img {
          max-width: 100% !important;
          max-height: 9.2in !important;
          width: auto !important;
          height: auto !important;
          object-fit: contain;
        }

        .fpr-viewport.fpr-printing-selection .fpr-container:not(.fpr-selection-container) {
          display: none !important;
        }

        .fpr-viewport.fpr-printing-selection .fpr-selection-container {
          display: block !important;
        }
      }
    `;

    const viewport = document.createElement("div");
    viewport.className = "fpr-viewport";

    // Floating minimal toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "fpr-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "FullPage Reader controls");

    const letterBtn = document.createElement("button");
    letterBtn.type = "button";
    letterBtn.className = "fpr-btn";
    letterBtn.textContent = "Letter (8.5\")";
    letterBtn.setAttribute("aria-pressed", "true");

    const fullWidthBtn = document.createElement("button");
    fullWidthBtn.type = "button";
    fullWidthBtn.className = "fpr-btn";
    fullWidthBtn.textContent = "Full Window";
    fullWidthBtn.setAttribute("aria-pressed", "false");

    const printBtn = document.createElement("button");
    printBtn.type = "button";
    printBtn.className = "fpr-btn";
    printBtn.textContent = "Print";
    printBtn.addEventListener("click", () => window.print());

    let printSelectionBtn = null;
    if (IS_CHROME) {
      printSelectionBtn = document.createElement("button");
      printSelectionBtn.type = "button";
      printSelectionBtn.className = "fpr-btn";
      printSelectionBtn.textContent = "Print Selection";
      printSelectionBtn.disabled = true;
      printSelectionBtn.title = "Highlight text in the article to print only the selection";
      // Prevent clicking the button from clearing the active text selection
      printSelectionBtn.addEventListener("mousedown", (e) => e.preventDefault());
    }

    const divider = document.createElement("div");
    divider.className = "fpr-divider";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "fpr-btn";
    closeBtn.textContent = "Exit (Esc)";
    closeBtn.addEventListener("click", exitReaderView);

    if (printSelectionBtn) {
      toolbar.append(letterBtn, fullWidthBtn, printBtn, printSelectionBtn, divider, closeBtn);
    } else {
      toolbar.append(letterBtn, fullWidthBtn, printBtn, divider, closeBtn);
    }

    const container = document.createElement("main");
    container.className = "fpr-container";

    letterBtn.addEventListener("click", () => {
      container.classList.remove("fpr-full-width");
      letterBtn.setAttribute("aria-pressed", "true");
      fullWidthBtn.setAttribute("aria-pressed", "false");
    });

    fullWidthBtn.addEventListener("click", () => {
      container.classList.add("fpr-full-width");
      letterBtn.setAttribute("aria-pressed", "false");
      fullWidthBtn.setAttribute("aria-pressed", "true");
    });

    if (!titleInfo.alreadyInArticle && titleInfo.text) {
      const header = document.createElement("header");
      header.className = "fpr-header";

      const h1 = document.createElement("h1");
      h1.className = "fpr-title";
      h1.textContent = titleInfo.text;
      header.appendChild(h1);

      const meta = document.createElement("div");
      meta.className = "fpr-meta";
      meta.textContent = window.location.hostname || "Reader View";
      header.appendChild(meta);

      container.appendChild(header);
    }

    const content = document.createElement("article");
    content.className = "fpr-content";

    if (leadImg) {
      content.appendChild(leadImg);
    }

    // Move children of clonedArticle into the clean reader <article>
    while (clonedArticle.firstChild) {
      content.appendChild(clonedArticle.firstChild);
    }

    container.appendChild(content);
    viewport.append(toolbar, container);

    if (IS_CHROME && printSelectionBtn) {
      const CONTEXT_WRAPPER_TAGS = new Set([
        "h1", "h2", "h3", "h4", "h5", "h6",
        "p", "blockquote", "pre", "code",
        "ul", "ol", "li", "strong", "b", "em", "i", "a"
      ]);

      function getActiveSelectionRange() {
        const sel =
          (typeof shadow.getSelection === "function" && shadow.getSelection()) ||
          window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

        const range = sel.getRangeAt(0);
        if (!range || range.collapsed) return null;

        if (
          !container.contains(range.commonAncestorContainer) &&
          !range.intersectsNode(container)
        ) {
          return null;
        }

        const text = sel.toString().trim();
        if (!text) {
          const frag = range.cloneContents();
          if (!frag.querySelector("img, picture, svg, table, pre")) {
            return null;
          }
        }

        return range.cloneRange();
      }

      function updatePrintSelectionState() {
        const hasSelection = Boolean(getActiveSelectionRange());
        printSelectionBtn.disabled = !hasSelection;
        printSelectionBtn.title = hasSelection
          ? "Print only the highlighted text"
          : "Highlight text in the article to print only the selection";
      }

      function buildSelectionFragment(range) {
        let fragment = range.cloneContents();

        // If selection is strictly inside a single formatting ancestor (e.g. h2, blockquote, pre, li),
        // preserve that ancestor's tag and inline typography so printing keeps the exact styling.
        let curr = range.commonAncestorContainer;
        if (curr.nodeType === Node.TEXT_NODE) {
          curr = curr.parentElement;
        }
        while (curr && curr !== content && curr !== container) {
          const tag = curr.tagName ? curr.tagName.toLowerCase() : "";
          if (CONTEXT_WRAPPER_TAGS.has(tag)) {
            const wrapper = curr.cloneNode(false);
            wrapper.appendChild(fragment);
            const nextFrag = document.createDocumentFragment();
            nextFrag.appendChild(wrapper);
            fragment = nextFrag;
          }
          curr = curr.parentElement;
        }
        return fragment;
      }

      function printSelectedArea() {
        const range = getActiveSelectionRange();
        if (!range) return;

        // Remove any leftover selection print container
        const prev = viewport.querySelector(".fpr-selection-container");
        if (prev) prev.remove();

        const selContainer = document.createElement("main");
        selContainer.className = "fpr-container fpr-selection-container";

        const selArticle = document.createElement("article");
        selArticle.className = "fpr-content";
        selArticle.appendChild(buildSelectionFragment(range));
        selContainer.appendChild(selArticle);
        viewport.appendChild(selContainer);

        viewport.classList.add("fpr-printing-selection");

        let cleanedUp = false;
        const cleanupPrintSelection = () => {
          if (cleanedUp) return;
          cleanedUp = true;
          viewport.classList.remove("fpr-printing-selection");
          selContainer.remove();
        };

        window.addEventListener("afterprint", cleanupPrintSelection, { once: true });
        try {
          window.print();
        } finally {
          // Ensure cleanup runs even if afterprint was skipped or already fired
          setTimeout(cleanupPrintSelection, 0);
        }
      }

      printSelectionBtn.addEventListener("click", printSelectedArea);

      document.addEventListener("selectionchange", updatePrintSelectionState);
      viewport.addEventListener("mouseup", updatePrintSelectionState);
      viewport.addEventListener("keyup", updatePrintSelectionState);

      cleanupSelectionListener = () => {
        document.removeEventListener("selectionchange", updatePrintSelectionState);
        viewport.removeEventListener("mouseup", updatePrintSelectionState);
        viewport.removeEventListener("keyup", updatePrintSelectionState);
      };
    }

    if (capturedDropCapCss.length > 0) {
      style.textContent += "\n" + capturedDropCapCss.join("\n");
    }

    shadow.append(style, viewport);
    host.__fprCleanup = exitReaderView;
    (document.body || document.documentElement).appendChild(host);

    document.addEventListener("keydown", onKeyDown, true);
  }

  buildReaderView();
})();
