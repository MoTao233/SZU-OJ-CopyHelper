// ==UserScript==
// @name         OJ Copy Helper
// @namespace    https://openai.local/oj-copy-helper
// @version      0.3.1
// @description  Copy the current OJ problem into a structured prompt for AI.
// @author       OpenAI Codex
// @match        http://172.31.221.68/*
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const APP_ID = 'oj-copy-helper';
  const VERSION = '0.3.1';
  const BUTTON_ID = `${APP_ID}-button`;
  const TOAST_ID = `${APP_ID}-toast`;
  const STYLE_ID = `${APP_ID}-style`;
  const BRIDGE_ID = `${APP_ID}-bridge`;
  const REQUEST_EVENT = `${APP_ID}:extract-request`;
  const RESPONSE_EVENT = `${APP_ID}:extract-response`;
  const API_BASE = '/api';
  const CODING_PROBLEM_TYPE = 0;
  const DEFAULT_MISSING_TEXT = '\u672a\u63d0\u53d6\u5230';
  const REFRESH_DELAY_MS = 180;
  const REQUEST_TIMEOUT_MS = 1800;

  const UI_TEXT = {
    buttonIdle: '\u590d\u5236\u9898\u9762\u7ed9 AI',
    buttonLoading: '\u63d0\u53d6\u4e2d...',
    success: '\u9898\u9762\u5df2\u590d\u5236\u5230\u526a\u8d34\u677f',
    failure: '\u672a\u627e\u5230\u53ef\u7528\u7684\u9898\u76ee\u6570\u636e',
    clipboardFailure: '\u590d\u5236\u5931\u8d25\uff0c\u8bf7\u68c0\u67e5 Tampermonkey \u548c\u526a\u8d34\u677f\u6743\u9650',
    notProblemPage: '\u5f53\u524d\u7248\u672c\u53ea\u652f\u6301\u6bd4\u8d5b\u9875\u91cc\u7684\u7f16\u7a0b\u9898',
    unsupported: '\u5f53\u524d\u9898\u76ee\u4e0d\u662f\u672c\u7248\u672c\u652f\u6301\u7684\u7f16\u7a0b\u9898',
    unresolved: '\u65e0\u6cd5\u552f\u4e00\u786e\u5b9a\u5f53\u524d\u6b63\u5728\u67e5\u770b\u7684\u9898\u76ee',
    apiNonJson: '\u6bd4\u8d5b\u63a5\u53e3\u6ca1\u6709\u8fd4\u56de JSON\uff0c\u8bf7\u68c0\u67e5\u767b\u5f55\u72b6\u6001\u6216\u63a5\u53e3\u8def\u5f84',
    apiUnavailable: '\u65e0\u6cd5\u83b7\u53d6\u6bd4\u8d5b\u63a5\u53e3\u6570\u636e',
    noCodingProblem: '\u5f53\u524d\u6bd4\u8d5b\u9875\u9762\u4e0d\u662f\u7f16\u7a0b\u9898\uff0c\u6216\u6682\u4e0d\u652f\u6301\u8fd9\u79cd\u9898\u578b'
  };

  let buttonElement = null;
  let toastElement = null;
  let refreshTimer = 0;
  let rootObserver = null;
  let historyPatched = false;
  let requestSequence = 0;

  install();

  function install() {
    injectStyles();
    injectPageBridge();
    bindGlobalListeners();
    exposeUserscriptDebugHelpers();
    scheduleRefresh();
  }

  function bindGlobalListeners() {
    if (!historyPatched) {
      patchHistoryMethod('pushState');
      patchHistoryMethod('replaceState');
      historyPatched = true;
    }

    window.addEventListener('load', scheduleRefresh, true);
    window.addEventListener('popstate', scheduleRefresh, true);
    window.addEventListener('hashchange', scheduleRefresh, true);
    window.addEventListener(`${APP_ID}:locationchange`, scheduleRefresh, true);

    rootObserver = new MutationObserver(() => {
      if (!isLikelyProblemRoute()) {
        return;
      }

      if (!buttonElement || buttonElement.dataset.hidden === 'true') {
        scheduleRefresh();
      }
    });

    const root = document.body || document.documentElement;
    if (root) {
      rootObserver.observe(root, {
        childList: true,
        subtree: true
      });
    }
  }

  function patchHistoryMethod(methodName) {
    const original = history[methodName];
    if (typeof original !== 'function') {
      return;
    }

    history[methodName] = function patchedHistoryMethod(...args) {
      const result = original.apply(this, args);
      window.dispatchEvent(new Event(`${APP_ID}:locationchange`));
      return result;
    };
  }

  function scheduleRefresh() {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(refreshUI, REFRESH_DELAY_MS);
  }

  function refreshUI() {
    injectPageBridge();
    ensureUI();

    if (isLikelyProblemRoute()) {
      buttonElement.dataset.hidden = 'false';
      return;
    }

    buttonElement.dataset.hidden = 'true';
    buttonElement.disabled = false;
    buttonElement.textContent = UI_TEXT.buttonIdle;
  }

  function ensureUI() {
    if (!buttonElement) {
      buttonElement = document.createElement('button');
      buttonElement.id = BUTTON_ID;
      buttonElement.type = 'button';
      buttonElement.dataset.hidden = 'true';
      buttonElement.textContent = UI_TEXT.buttonIdle;
      buttonElement.addEventListener('click', handleCopyClick);
      (document.body || document.documentElement).appendChild(buttonElement);
    }

    if (!toastElement) {
      toastElement = document.createElement('div');
      toastElement.id = TOAST_ID;
      toastElement.setAttribute('role', 'status');
      toastElement.setAttribute('aria-live', 'polite');
      (document.body || document.documentElement).appendChild(toastElement);
    }
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) {
      return;
    }

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${BUTTON_ID} {
        position: fixed;
        right: 24px;
        bottom: 24px;
        z-index: 2147483647;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 148px;
        padding: 12px 16px;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(135deg, #0d223f, #1f6fb2);
        color: #f6fbff;
        font-size: 14px;
        font-weight: 700;
        line-height: 1;
        box-shadow: 0 12px 30px rgba(8, 19, 36, 0.28);
        cursor: pointer;
        transition: transform 120ms ease, opacity 120ms ease, box-shadow 120ms ease;
      }

      #${BUTTON_ID}:hover {
        transform: translateY(-1px);
        box-shadow: 0 14px 34px rgba(8, 19, 36, 0.34);
      }

      #${BUTTON_ID}:disabled {
        cursor: wait;
        opacity: 0.72;
        transform: none;
      }

      #${BUTTON_ID}[data-hidden="true"] {
        display: none;
      }

      #${TOAST_ID} {
        position: fixed;
        right: 24px;
        bottom: 84px;
        z-index: 2147483647;
        max-width: min(460px, calc(100vw - 32px));
        padding: 10px 14px;
        border-radius: 14px;
        background: rgba(8, 19, 36, 0.94);
        color: #f6fbff;
        font-size: 13px;
        line-height: 1.45;
        box-shadow: 0 12px 28px rgba(8, 19, 36, 0.25);
        opacity: 0;
        transform: translateY(6px);
        pointer-events: none;
        transition: opacity 140ms ease, transform 140ms ease;
      }

      #${TOAST_ID}[data-visible="true"] {
        opacity: 1;
        transform: translateY(0);
      }

      @media (max-width: 768px) {
        #${BUTTON_ID} {
          right: 16px;
          bottom: 16px;
          min-width: 136px;
          padding: 11px 14px;
          font-size: 13px;
        }

        #${TOAST_ID} {
          right: 16px;
          bottom: 72px;
        }
      }
    `;

    document.head.appendChild(style);
  }

  async function handleCopyClick() {
    ensureUI();

    if (!isLikelyProblemRoute()) {
      showToast(UI_TEXT.notProblemPage);
      return;
    }

    setButtonLoading(true);

    try {
      const contestResult = await extractContestProblem();
      let problem = contestResult.ok ? contestResult.problem : null;
      let pageResult = null;

      if (!problem) {
        pageResult = await requestStructuredProblemFromPage();
        if (canUseStructuredPageProblem(pageResult)) {
          problem = normalizePageProblem(pageResult);
        }
      }

      if (!problem) {
        console.warn(`[${APP_ID}] extraction failed`, {
          contestResult,
          pageResult,
          domFallback: extractProblemFromDom()
        });
        showToast(getFailureToastMessage(contestResult, pageResult));
        return;
      }

      const payload = formatProblemForAI(problem);
      const copied = await copyText(payload);

      if (!copied) {
        showToast(UI_TEXT.clipboardFailure);
        return;
      }

      showToast(UI_TEXT.success);
    } catch (error) {
      console.error(`[${APP_ID}] copy failed`, error);
      showToast(UI_TEXT.failure);
    } finally {
      setButtonLoading(false);
    }
  }

  async function extractContestProblem() {
    const contestId = getContestIdFromRoute();
    if (!contestId) {
      return {
        ok: false,
        reason: 'unsupported-route',
        route: getRoutePath()
      };
    }

    const apiResult = await fetchContestApiPayload(contestId);
    if (!apiResult.ok) {
      return apiResult;
    }

    const reference = await resolveCurrentProblemReference();
    return normalizeContestProblem(apiResult.contest, reference, contestId);
  }

  async function fetchContestApiPayload(contestId) {
    const url = `${API_BASE}/contests/${contestId}/`;

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        },
        credentials: 'include'
      });

      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      const responseText = await response.text();

      if (!response.ok) {
        return {
          ok: false,
          reason: 'http-error',
          status: response.status,
          url,
          contentType,
          bodyPreview: previewResponseText(responseText)
        };
      }

      const parsed = safeJsonParse(responseText);
      if (!parsed.ok) {
        return {
          ok: false,
          reason: contentType.includes('json') ? 'invalid-json' : 'non-json-response',
          status: response.status,
          url,
          contentType,
          bodyPreview: previewResponseText(responseText),
          error: parsed.error
        };
      }

      return {
        ok: true,
        reason: 'api',
        contestId,
        url,
        status: response.status,
        contentType,
        contest: parsed.value
      };
    } catch (error) {
      return {
        ok: false,
        reason: 'request-failed',
        url,
        error: String((error && error.stack) || error)
      };
    }
  }

  function setButtonLoading(isLoading) {
    if (!buttonElement) {
      return;
    }

    buttonElement.disabled = isLoading;
    buttonElement.textContent = isLoading ? UI_TEXT.buttonLoading : UI_TEXT.buttonIdle;
  }

  function showToast(message) {
    if (!toastElement) {
      return;
    }

    toastElement.textContent = message;
    toastElement.dataset.visible = 'true';
    window.clearTimeout(showToast.timerId);
    showToast.timerId = window.setTimeout(() => {
      if (toastElement) {
        toastElement.dataset.visible = 'false';
      }
    }, 2600);
  }

  function getRoutePath() {
    const hash = String(location.hash || '');
    if (hash.startsWith('#/')) {
      return hash.slice(1);
    }

    return location.pathname || '/';
  }

  function isLikelyProblemRoute() {
    return !!getContestIdFromRoute();
  }

  function getContestIdFromRoute() {
    const route = getRoutePath();
    const match = route.match(/^\/contest\/(\d+)/i);
    return match ? match[1] : '';
  }

  function injectPageBridge() {
    if (document.getElementById(BRIDGE_ID)) {
      return;
    }

    const script = document.createElement('script');
    script.id = BRIDGE_ID;
    script.textContent = buildPageBridgeSource();
    (document.documentElement || document.head || document.body).appendChild(script);
    script.remove();
  }

  function buildPageBridgeSource() {
    return `
      (() => {
        const APP_ID = ${JSON.stringify(APP_ID)};
        const VERSION = ${JSON.stringify(VERSION)};
        const REQUEST_EVENT = ${JSON.stringify(REQUEST_EVENT)};
        const RESPONSE_EVENT = ${JSON.stringify(RESPONSE_EVENT)};

        if (window.__ojCopyHelperPage && window.__ojCopyHelperPage.version === VERSION) {
          return;
        }

        function normalizeLineEndings(text) {
          return String(text || '').replace(/\\r\\n?/g, '\\n');
        }

        function normalizeText(text) {
          return normalizeLineEndings(text)
            .replace(/\\u00a0/g, ' ')
            .replace(/[ \\t]+\\n/g, '\\n')
            .replace(/\\n{3,}/g, '\\n\\n')
            .replace(/[ \\t]{2,}/g, ' ')
            .trim();
        }

        function htmlToText(html) {
          if (html == null) {
            return '';
          }

          const container = document.createElement('div');
          container.innerHTML = String(html);
          return normalizeText(container.innerText || container.textContent || '');
        }

        function arrayToText(items) {
          if (!Array.isArray(items)) {
            return '';
          }

          return items
            .map((item) => normalizeText(item))
            .filter(Boolean);
        }

        function looksLikeCodingProblem(problem) {
          if (!problem || typeof problem !== 'object') {
            return false;
          }

          const hasTitle = typeof problem.title === 'string' && problem.title.trim();
          const hasDescription = typeof problem.description === 'string' && problem.description.trim();
          const hasSamples =
            (Array.isArray(problem.sample_input) && problem.sample_input.length > 0) ||
            (Array.isArray(problem.sample_output) && problem.sample_output.length > 0);
          const hasIODescription =
            (typeof problem.input_description === 'string' && problem.input_description.trim()) ||
            (typeof problem.output_description === 'string' && problem.output_description.trim());

          return !!(hasTitle && (hasDescription || hasSamples || hasIODescription));
        }

        function isVisibleElement(element) {
          if (!(element instanceof Element)) {
            return false;
          }

          const style = window.getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden') {
            return false;
          }

          return !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
        }

        function pushProblemCandidate(list, source, problem, element) {
          if (!looksLikeCodingProblem(problem)) {
            return;
          }

          list.push({
            source,
            element,
            problem
          });
        }

        function collectProblemCandidatesFromVm(vm, element, list) {
          if (!vm || typeof vm !== 'object') {
            return;
          }

          pushProblemCandidate(list, 'vm.problem', vm.problem, element);
          pushProblemCandidate(list, 'vm.$props.problem', vm.$props && vm.$props.problem, element);
          pushProblemCandidate(list, 'vm.currentProblem', vm.currentProblem, element);

          if (Array.isArray(vm.problems) && typeof vm.currentType === 'number') {
            const currentBucket = vm.problems[vm.currentType];
            if (Array.isArray(currentBucket)) {
              pushProblemCandidate(
                list,
                'vm.problems[currentType][currentIndex]',
                currentBucket[vm.currentIndex || 0],
                element
              );
            }
          }

          if (Array.isArray(vm.problems) && Array.isArray(vm.problems[0]) && typeof vm.currentIndex === 'number') {
            pushProblemCandidate(list, 'vm.problems[0][currentIndex]', vm.problems[0][vm.currentIndex], element);
          }
        }

        function scoreCandidate(candidate) {
          let score = 0;
          const problem = candidate.problem || {};

          if (isVisibleElement(candidate.element)) {
            score += 10;
          }

          if (problem.description) {
            score += 10;
          }

          if (problem.input_description) {
            score += 5;
          }

          if (problem.output_description) {
            score += 5;
          }

          if (Array.isArray(problem.sample_input) && problem.sample_input.length) {
            score += 9;
          }

          if (Array.isArray(problem.sample_output) && problem.sample_output.length) {
            score += 9;
          }

          if (typeof problem.id !== 'undefined' && problem.id !== null) {
            score += 2;
          }

          return score;
        }

        function serializeProblem(problem, source) {
          const sampleInput = arrayToText(problem.sample_input);
          const sampleOutput = arrayToText(problem.sample_output);

          return {
            ok: true,
            reason: 'structured',
            source,
            problem: {
              id: typeof problem.id === 'undefined' ? null : problem.id,
              title: normalizeText(problem.title),
              description: htmlToText(problem.description),
              inputDescription: htmlToText(problem.input_description),
              outputDescription: htmlToText(problem.output_description),
              ioMode: normalizeText(problem.io_mode),
              sampleInput,
              sampleOutput,
              hint: htmlToText(problem.hint)
            }
          };
        }

        function extractFromVueTree() {
          const elements = Array.from(document.querySelectorAll('body *'));
          const seenVms = new Set();
          const candidates = [];

          for (const element of elements) {
            const vm = element.__vue__;
            if (!vm || seenVms.has(vm)) {
              continue;
            }

            seenVms.add(vm);
            collectProblemCandidatesFromVm(vm, element, candidates);
          }

          if (!candidates.length) {
            return null;
          }

          candidates.sort((left, right) => scoreCandidate(right) - scoreCandidate(left));
          const best = candidates[0];
          return serializeProblem(best.problem, best.source);
        }

        function resolveContestProblem() {
          const elements = Array.from(document.querySelectorAll('body *'));
          const seenVms = new Set();
          const candidates = [];

          for (const element of elements) {
            const vm = element.__vue__;
            if (!vm || seenVms.has(vm)) {
              continue;
            }

            seenVms.add(vm);

            if (typeof vm.currentType !== 'number' || typeof vm.currentIndex !== 'number' || !vm.problems) {
              continue;
            }

            const bucket = Array.isArray(vm.problems[vm.currentType])
              ? vm.problems[vm.currentType]
              : Array.isArray(vm.problems[String(vm.currentType)])
                ? vm.problems[String(vm.currentType)]
                : null;

            const currentProblem = Array.isArray(bucket) ? bucket[vm.currentIndex] : null;
            candidates.push({
              element,
              currentType: vm.currentType,
              currentIndex: vm.currentIndex,
              currentProblem
            });
          }

          if (!candidates.length) {
            return {
              ok: false,
              reason: 'not-found'
            };
          }

          candidates.sort((left, right) => Number(isVisibleElement(right.element)) - Number(isVisibleElement(left.element)));
          const best = candidates[0];

          return {
            ok: true,
            reason: 'vm-contest-state',
            source: 'vm.contestState',
            currentType: best.currentType,
            currentIndex: best.currentIndex,
            problemId: best.currentProblem && best.currentProblem.id != null ? best.currentProblem.id : null,
            title: best.currentProblem && best.currentProblem.title ? normalizeText(best.currentProblem.title) : ''
          };
        }

        function readSampleTextFromColumn(column) {
          if (!(column instanceof Element)) {
            return '';
          }

          const textarea = column.querySelector('textarea');
          if (textarea && typeof textarea.value === 'string' && textarea.value.trim()) {
            return normalizeText(textarea.value);
          }

          const outputRow = column.querySelector('.output-row');
          if (outputRow) {
            return normalizeText(outputRow.innerText || outputRow.textContent || '');
          }

          return '';
        }

        function extractFromDom() {
          const titleNode =
            document.querySelector('.el-main h3') ||
            document.querySelector('.main-container h3') ||
            document.querySelector('h3');

          const title = normalizeText(titleNode ? titleNode.innerText || titleNode.textContent || '' : '');
          const labels = Array.from(document.querySelectorAll('p.title'));
          const sections = {
            description: '',
            inputDescription: '',
            outputDescription: '',
            ioMode: '',
            hint: ''
          };

          for (const label of labels) {
            const labelText = normalizeText(label.innerText || label.textContent || '').toLowerCase();
            const contentNode = label.nextElementSibling;
            const contentText = normalizeText(contentNode ? contentNode.innerText || contentNode.textContent || '' : '');
            if (!contentText) {
              continue;
            }

            if (labelText === 'description') {
              sections.description = contentText;
            } else if (labelText === 'input') {
              sections.inputDescription = contentText;
            } else if (labelText === 'output') {
              sections.outputDescription = contentText;
            } else if (labelText === 'io模式' || labelText === 'io mode') {
              sections.ioMode = contentText;
            } else if (labelText === 'hint') {
              sections.hint = contentText;
            }
          }

          const sampleInput = [];
          const sampleOutput = [];
          const sampleRows = Array.from(document.querySelectorAll('.el-row'));

          for (const row of sampleRows) {
            const columns = row.querySelectorAll('.el-col');
            for (const column of columns) {
              const titleElement = column.querySelector('.title');
              const sectionTitle = normalizeText(titleElement ? titleElement.innerText || titleElement.textContent || '' : '').toLowerCase();
              const text = readSampleTextFromColumn(column);

              if (!text) {
                continue;
              }

              if (sectionTitle.includes('sample input')) {
                sampleInput.push(text);
              } else if (sectionTitle.includes('sample output')) {
                sampleOutput.push(text);
              }
            }
          }

          if (!title && !sections.description && !sampleInput.length && !sampleOutput.length) {
            return {
              ok: false,
              reason: 'unsupported'
            };
          }

          return {
            ok: true,
            reason: 'dom-fallback',
            source: 'dom',
            problem: {
              id: null,
              title,
              description: sections.description,
              inputDescription: sections.inputDescription,
              outputDescription: sections.outputDescription,
              ioMode: sections.ioMode,
              sampleInput,
              sampleOutput,
              hint: sections.hint
            }
          };
        }

        function extract() {
          const vueResult = extractFromVueTree();
          if (vueResult) {
            return vueResult;
          }

          return extractFromDom();
        }

        window.__ojCopyHelperPage = {
          version: VERSION,
          extract,
          resolveCurrentProblem: resolveContestProblem
        };

        window.addEventListener(REQUEST_EVENT, (event) => {
          const detail = event && event.detail ? event.detail : {};
          const requestId = detail.requestId || '';
          let payload;

          try {
            payload = extract();
          } catch (error) {
            payload = {
              ok: false,
              reason: 'exception',
              error: String((error && error.stack) || error)
            };
          }

          window.dispatchEvent(
            new CustomEvent(RESPONSE_EVENT, {
              detail: {
                requestId,
                payload
              }
            })
          );
        }, false);
      })();
    `;
  }

  async function requestStructuredProblemFromPage() {
    injectPageBridge();

    const pageWindow = getPageWindow();
    if (pageWindow && pageWindow.__ojCopyHelperPage && typeof pageWindow.__ojCopyHelperPage.extract === 'function') {
      try {
        return pageWindow.__ojCopyHelperPage.extract();
      } catch (error) {
        console.warn(`[${APP_ID}] direct page extraction failed`, error);
      }
    }

    return new Promise((resolve) => {
      const requestId = String(++requestSequence);

      const cleanup = () => {
        window.clearTimeout(timeoutId);
        window.removeEventListener(RESPONSE_EVENT, onResponse, true);
      };

      const onResponse = (event) => {
        const detail = event && event.detail ? event.detail : {};
        if (detail.requestId !== requestId) {
          return;
        }

        cleanup();
        resolve(detail.payload || null);
      };

      const timeoutId = window.setTimeout(() => {
        cleanup();
        resolve(null);
      }, REQUEST_TIMEOUT_MS);

      window.addEventListener(RESPONSE_EVENT, onResponse, true);
      window.dispatchEvent(
        new CustomEvent(REQUEST_EVENT, {
          detail: {
            requestId
          }
        })
      );
    });
  }

  async function resolveCurrentProblemReference() {
    const headingProblemId = extractCurrentProblemIdFromHeading();
    const headingTitle = extractVisibleProblemTitleFromHeading();
    const pageRef = readDirectPageContestProblemReference();

    return {
      ok: !!(
        headingProblemId ||
        headingTitle ||
        (pageRef && pageRef.ok)
      ),
      source: pageRef && pageRef.ok ? pageRef.source : headingProblemId ? 'heading-id' : headingTitle ? 'heading-title' : 'none',
      problemId: pageRef && pageRef.ok && pageRef.problemId != null ? String(pageRef.problemId) : headingProblemId,
      title: pageRef && pageRef.ok && pageRef.title ? pageRef.title : headingTitle,
      currentType: pageRef && pageRef.ok && typeof pageRef.currentType === 'number' ? pageRef.currentType : null,
      currentIndex: pageRef && pageRef.ok && typeof pageRef.currentIndex === 'number' ? pageRef.currentIndex : null,
      headingProblemId,
      headingTitle,
      pageRef
    };
  }

  function readDirectPageContestProblemReference() {
    injectPageBridge();

    const pageWindow = getPageWindow();
    if (
      !pageWindow ||
      !pageWindow.__ojCopyHelperPage ||
      typeof pageWindow.__ojCopyHelperPage.resolveCurrentProblem !== 'function'
    ) {
      return null;
    }

    try {
      return pageWindow.__ojCopyHelperPage.resolveCurrentProblem();
    } catch (error) {
      console.warn(`[${APP_ID}] resolveCurrentProblem failed`, error);
      return {
        ok: false,
        reason: 'exception',
        error: String((error && error.stack) || error)
      };
    }
  }

  function normalizePageProblem(result) {
    if (!result || !result.ok || !result.problem) {
      return null;
    }

    const sourceProblem = result.problem;
    const sampleInput = normalizeSampleArray(sourceProblem.sampleInput);
    const sampleOutput = normalizeSampleArray(sourceProblem.sampleOutput);

    const problem = {
      id: sourceProblem.id == null ? null : sourceProblem.id,
      title: normalizeText(sourceProblem.title) || inferTitleFromRoute(),
      description: normalizeText(sourceProblem.description),
      inputDescription: normalizeText(sourceProblem.inputDescription),
      outputDescription: normalizeText(sourceProblem.outputDescription),
      ioMode: normalizeIoMode(sourceProblem.ioMode),
      sampleInput,
      sampleOutput,
      hint: normalizeText(sourceProblem.hint)
    };

    if (!problem.title && !problem.description && !sampleInput.length && !sampleOutput.length) {
      return null;
    }

    return problem;
  }

  function canUseStructuredPageProblem(result) {
    return !!(result && result.ok && result.reason === 'structured' && result.problem);
  }

  function getFailureToastMessage(contestResult, pageResult) {
    if (canUseStructuredPageProblem(pageResult)) {
      return UI_TEXT.failure;
    }

    const reason = contestResult && contestResult.reason ? contestResult.reason : '';
    if (reason === 'unsupported-route') {
      return UI_TEXT.notProblemPage;
    }

    if (reason === 'non-coding-problem' || reason === 'no-coding-problems') {
      return UI_TEXT.noCodingProblem;
    }

    if (reason === 'unresolved-current-problem' || reason === 'ambiguous-title-match') {
      return UI_TEXT.unresolved;
    }

    if (reason === 'non-json-response' || reason === 'invalid-json') {
      return UI_TEXT.apiNonJson;
    }

    if (reason === 'http-error' || reason === 'request-failed' || reason === 'invalid-contest-payload') {
      return UI_TEXT.apiUnavailable;
    }

    if (pageResult && pageResult.reason === 'unsupported') {
      return UI_TEXT.unsupported;
    }

    return UI_TEXT.failure;
  }

  function previewResponseText(text) {
    return normalizeLineEndings(String(text || ''))
      .replace(/\s+/g, ' ')
      .slice(0, 220);
  }

  function safeJsonParse(text) {
    try {
      return {
        ok: true,
        value: JSON.parse(text)
      };
    } catch (error) {
      return {
        ok: false,
        error: String((error && error.message) || error)
      };
    }
  }

  function normalizeContestProblem(contest, reference, contestId) {
    if (!contest || typeof contest !== 'object' || !contest.problem_json) {
      return {
        ok: false,
        reason: 'invalid-contest-payload',
        contestId,
        reference
      };
    }

    const codingProblems = getContestProblemBucket(contest.problem_json, CODING_PROBLEM_TYPE)
      .filter(looksLikeCodingProblemFromApi);
    const allProblems = flattenContestProblems(contest.problem_json);

    if (!codingProblems.length) {
      return {
        ok: false,
        reason: 'no-coding-problems',
        contestId,
        reference
      };
    }

    if (reference && reference.currentType != null && reference.currentType !== CODING_PROBLEM_TYPE) {
      return {
        ok: false,
        reason: 'non-coding-problem',
        contestId,
        reference
      };
    }

    let candidate = null;
    let source = '';

    if (reference && reference.problemId) {
      candidate = codingProblems.find((problem) => String(problem.id) === String(reference.problemId));
      source = candidate ? 'problem-id' : '';

      if (!candidate) {
        const nonCodingMatch = allProblems.find((problem) => String(problem.id) === String(reference.problemId));
        if (nonCodingMatch) {
          return {
            ok: false,
            reason: 'non-coding-problem',
            contestId,
            reference
          };
        }
      }
    }

    if (!candidate && reference && reference.title) {
      const matches = codingProblems.filter((problem) => normalizeProblemTitle(problem.title) === normalizeProblemTitle(reference.title));
      if (matches.length === 1) {
        candidate = matches[0];
        source = 'problem-title';
      } else if (matches.length > 1) {
        return {
          ok: false,
          reason: 'ambiguous-title-match',
          contestId,
          reference,
          titleMatches: matches.map((problem) => ({ id: problem.id, title: problem.title }))
        };
      }
    }

    if (!candidate && reference && reference.currentType === CODING_PROBLEM_TYPE && Number.isInteger(reference.currentIndex)) {
      candidate = codingProblems[reference.currentIndex] || null;
      source = candidate ? 'current-index' : '';
    }

    if (!candidate && codingProblems.length === 1) {
      candidate = codingProblems[0];
      source = 'only-coding-problem';
    }

    if (!candidate) {
      return {
        ok: false,
        reason: 'unresolved-current-problem',
        contestId,
        reference,
        codingProblemIds: codingProblems.map((problem) => problem.id)
      };
    }

    return {
      ok: true,
      reason: 'api',
      source,
      contestId,
      reference,
      problem: normalizeContestApiProblem(candidate)
    };
  }

  function getContestProblemBucket(problemJson, bucketType) {
    if (!problemJson || typeof problemJson !== 'object') {
      return [];
    }

    const directBucket = problemJson[bucketType];
    if (Array.isArray(directBucket)) {
      return directBucket;
    }

    const stringBucket = problemJson[String(bucketType)];
    if (Array.isArray(stringBucket)) {
      return stringBucket;
    }

    return [];
  }

  function normalizeContestApiProblem(problem) {
    return {
      id: problem.id == null ? null : problem.id,
      title: normalizeText(problem.title) || inferTitleFromRoute(),
      description: htmlToPlainText(problem.description),
      inputDescription: htmlToPlainText(problem.input_description),
      outputDescription: htmlToPlainText(problem.output_description),
      ioMode: normalizeIoMode(problem.io_mode),
      sampleInput: normalizeApiSampleArray(problem.sample_input),
      sampleOutput: normalizeApiSampleArray(problem.sample_output),
      hint: htmlToPlainText(problem.hint)
    };
  }

  function flattenContestProblems(problemJson) {
    const result = [];
    const groups = Object.values(problemJson || {});

    for (const group of groups) {
      if (!Array.isArray(group)) {
        continue;
      }

      for (const problem of group) {
        if (problem && typeof problem === 'object' && !problem.deleted) {
          result.push(problem);
        }
      }
    }

    return result;
  }

  function looksLikeCodingProblemFromApi(problem) {
    if (!problem || typeof problem !== 'object') {
      return false;
    }

    if (problem.deleted) {
      return false;
    }

    return !!(
      normalizeText(problem.title) &&
      (
        (typeof problem.description === 'string' && problem.description.trim()) ||
        (typeof problem.input_description === 'string' && problem.input_description.trim()) ||
        (typeof problem.output_description === 'string' && problem.output_description.trim()) ||
        (Array.isArray(problem.sample_input) && problem.sample_input.length > 0) ||
        (Array.isArray(problem.sample_output) && problem.sample_output.length > 0)
      )
    );
  }

  function extractCurrentProblemIdFromHeading() {
    const heading = normalizeText(readNodeText(findProblemHeadingNode()));
    if (!heading) {
      return '';
    }

    const match = heading.match(/(?:^|[\[\(\u3010])\s*id\s*[:\uFF1A]\s*(\d+)/i);
    return match ? match[1] : '';
  }

  function extractVisibleProblemTitleFromHeading() {
    const heading = normalizeText(readNodeText(findProblemHeadingNode()));
    if (!heading) {
      return '';
    }

    let cleaned = heading
      .replace(/[\[\u3010]\s*id\s*[:\uFF1A]\s*\d+\s*[\]\u3011]/gi, '')
      .replace(/[\[\u3010]\s*\d+\s*\u5206\s*[\]\u3011]/gi, '')
      .replace(/^\s*[A-Z]\s*\.\s*/, '')
      .replace(/^Problem\s+\d+\s*[:.\-]?\s*/i, '')
      .trim();

    const lines = cleaned.split('\n').map((line) => line.trim()).filter(Boolean);
    cleaned = lines.length ? lines[0] : cleaned;

    return cleaned;
  }

  function findProblemHeadingNode() {
    return (
      document.querySelector('.el-main h3.problem-title') ||
      document.querySelector('.el-main .problem-title') ||
      document.querySelector('.main-container h3.problem-title') ||
      document.querySelector('.main-container h3') ||
      document.querySelector('h3.problem-title') ||
      document.querySelector('h3')
    );
  }

  function normalizeProblemTitle(title) {
    return normalizeText(title)
      .replace(/^\s*[A-Z]\s*\.\s*/, '')
      .replace(/^Problem\s+\d+\s*[:.\-]?\s*/i, '')
      .toLowerCase();
  }

  function normalizeApiSampleArray(value) {
    if (!Array.isArray(value)) {
      return [];
    }

    return value
      .map((item) => htmlToPlainText(item))
      .filter(Boolean);
  }

  function htmlToPlainText(html) {
    if (html == null || html === '') {
      return '';
    }

    const container = document.createElement('div');
    container.innerHTML = String(html);
    return normalizeText(container.innerText || container.textContent || '');
  }

  function extractProblemFromDom() {
    const titleNode =
      document.querySelector('.el-main h3') ||
      document.querySelector('.main-container h3') ||
      document.querySelector('h3');

    const title = normalizeText(readNodeText(titleNode)) || inferTitleFromRoute();
    const sections = {
      description: '',
      inputDescription: '',
      outputDescription: '',
      ioMode: '',
      hint: ''
    };

    const labels = Array.from(document.querySelectorAll('p.title'));
    for (const label of labels) {
      const labelText = normalizeText(readNodeText(label)).toLowerCase();
      const contentNode = label.nextElementSibling;
      const contentText = normalizeText(readNodeText(contentNode));
      if (!contentText) {
        continue;
      }

      if (labelText === 'description') {
        sections.description = contentText;
      } else if (labelText === 'input') {
        sections.inputDescription = contentText;
      } else if (labelText === 'output') {
        sections.outputDescription = contentText;
      } else if (labelText === 'io模式' || labelText === 'io mode') {
        sections.ioMode = contentText;
      } else if (labelText === 'hint') {
        sections.hint = contentText;
      }
    }

    const sampleInput = [];
    const sampleOutput = [];
    const sampleRows = Array.from(document.querySelectorAll('.el-row'));

    for (const row of sampleRows) {
      const columns = Array.from(row.querySelectorAll('.el-col'));
      for (const column of columns) {
        const titleElement = column.querySelector('.title');
        const sectionTitle = normalizeText(readNodeText(titleElement)).toLowerCase();
        const text = extractSampleTextFromColumn(column);
        if (!text) {
          continue;
        }

        if (sectionTitle.includes('sample input')) {
          sampleInput.push(text);
        } else if (sectionTitle.includes('sample output')) {
          sampleOutput.push(text);
        }
      }
    }

    if (!title && !sections.description && !sampleInput.length && !sampleOutput.length) {
      return null;
    }

    return {
      id: null,
      title,
      description: sections.description,
      inputDescription: sections.inputDescription,
      outputDescription: sections.outputDescription,
      ioMode: sections.ioMode,
      sampleInput,
      sampleOutput,
      hint: sections.hint
    };
  }

  function extractSampleTextFromColumn(column) {
    if (!(column instanceof Element)) {
      return '';
    }

    const textarea = column.querySelector('textarea');
    if (textarea && typeof textarea.value === 'string' && textarea.value.trim()) {
      return normalizeText(textarea.value);
    }

    const outputRow = column.querySelector('.output-row');
    if (outputRow) {
      return normalizeText(readNodeText(outputRow));
    }

    return '';
  }

  function inferTitleFromRoute() {
    const route = getRoutePath();
    const match = route.match(/\/contest\/(\d+)/i) || route.match(/\/problems?\/([^/?#]+)/i) || route.match(/\/problem\/([^/?#]+)/i);
    if (!match || !match[1]) {
      return '';
    }

    return `Problem ${match[1]}`;
  }

  function formatProblemForAI(problem) {
    const lines = [];

    lines.push(`\u9898\u76ee: ${problem.title || DEFAULT_MISSING_TEXT}`);

    lines.push('');
    lines.push('\u9898\u76ee\u63cf\u8ff0:');
    lines.push(problem.description || DEFAULT_MISSING_TEXT);

    if (problem.inputDescription) {
      lines.push('');
      lines.push('\u8f93\u5165\u63cf\u8ff0:');
      lines.push(problem.inputDescription);
    }

    if (problem.outputDescription) {
      lines.push('');
      lines.push('\u8f93\u51fa\u63cf\u8ff0:');
      lines.push(problem.outputDescription);
    }

    if (problem.ioMode) {
      lines.push('');
      lines.push('IO\u6a21\u5f0f:');
      lines.push(problem.ioMode);
    }

    lines.push('');
    lines.push('\u8f93\u5165\u6837\u4f8b:');
    lines.push(formatSampleBlocks(problem.sampleInput));

    lines.push('');
    lines.push('\u8f93\u51fa\u6837\u4f8b:');
    lines.push(formatSampleBlocks(problem.sampleOutput));

    if (problem.hint) {
      lines.push('');
      lines.push('\u63d0\u793a:');
      lines.push(problem.hint);
    }

    return lines.join('\n');
  }

  function formatSampleBlocks(samples) {
    const items = normalizeSampleArray(samples);
    if (!items.length) {
      return DEFAULT_MISSING_TEXT;
    }

    if (items.length === 1) {
      return items[0];
    }

    return items
      .map((sample, index) => [`[\u6837\u4f8b ${index + 1}]`, sample].join('\n'))
      .join('\n\n');
  }

  function normalizeSampleArray(value) {
    if (!Array.isArray(value)) {
      return [];
    }

    return value.map(normalizeText).filter(Boolean);
  }

  function normalizeIoMode(value) {
    const normalized = normalizeText(value).toLowerCase();
    if (!normalized) {
      return '';
    }

    if (normalized === 'stdio') {
      return 'Standard IO';
    }

    if (normalized === 'file') {
      return 'File IO';
    }

    return normalizeText(value);
  }

  async function copyText(text) {
    try {
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(text, 'text');
        return true;
      }
    } catch (error) {
      console.warn(`[${APP_ID}] GM_setClipboard failed`, error);
    }

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (error) {
      console.warn(`[${APP_ID}] navigator.clipboard.writeText failed`, error);
    }

    return legacyCopyText(text);
  }

  function legacyCopyText(text) {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', 'readonly');
      textarea.style.position = 'fixed';
      textarea.style.top = '-1000px';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      textarea.setSelectionRange(0, textarea.value.length);
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch (error) {
      console.warn(`[${APP_ID}] execCommand copy failed`, error);
      return false;
    }
  }

  function normalizeText(text) {
    return normalizeLineEndings(text)
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  function normalizeLineEndings(text) {
    return String(text || '').replace(/\r\n?/g, '\n');
  }

  function readNodeText(node) {
    if (!(node instanceof Element)) {
      return '';
    }

    return node.innerText || node.textContent || '';
  }

  function getPageWindow() {
    if (typeof unsafeWindow !== 'undefined') {
      return unsafeWindow;
    }

    return window;
  }

  function exposeUserscriptDebugHelpers() {
    const pageWindow = getPageWindow();
    pageWindow.__ojCopyHelperUserscript = {
      version: VERSION,
      route: getRoutePath,
      refresh: scheduleRefresh,
      extractContestRaw: async () => fetchContestApiPayload(getContestIdFromRoute()),
      resolveCurrentProblemRef: resolveCurrentProblemReference,
      extractContestProblem: extractContestProblem,
      extractFromContestApi: extractContestProblem,
      extractFromPage: requestStructuredProblemFromPage,
      extractFromDom: extractProblemFromDom
    };
  }
})();
