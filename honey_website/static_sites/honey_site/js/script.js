// A bit of naming confusion here:
// - visitorId cookie is a generated session ID.
// - visitId cookie is a visit ID that is unique for each visit.
// - visitorId variable is the fingerprintJS hash (same in response payloads).
var cookieName = "visitorId";
var visitIDCookieName = "visitId";
var fingerprintCookieName = "visitorFingerprint";
var visitorId = null;
var eventFrames = [];
export const countWebsiteVersion = "__COUNT_WEBSITE_VERSION__";
const testVersion = "__TEST_WEBSITE_VERSION__";

const EVENT_FRAMES_LIMIT = 500;
// Base domain where script was loaded from
// "https://<host>/<ver>" on honey site and "https://<host>" when injected
const BASE_URL = new URL("..", import.meta.url).href.replace(/\/$/, "");
// Cookies are read once so a page open past their expiry keeps its version/ID
const VERSION_LENGTH = 10;
const urlVersion = new URL(import.meta.url).pathname.split("/")[1];
// The cookie takes priority over the version in the script's URL
const WEBSITE_VERSION =
    getCookie("website_version") || // Benchmark site takes priority
    (urlVersion.length === VERSION_LENGTH ? urlVersion : null); // Our site
// The server expects data at /<ver>/<endpoint>. Without a version, it stores
// the request in improper_requests.
const COLLECTION_URL =
    new URL(BASE_URL).origin + (WEBSITE_VERSION ? "/" + WEBSITE_VERSION : "");
// Unique per full page load. Not a cookie, since tabs would overwrite it.
const PAGE_ID = generateUUID();
// Set by the server's entry route; missing if the visitor didn't go through it
const SID = getCookie("sid_" + location.hostname.split(".")[0]);
const PRIVACY = WEBSITE_VERSION === countWebsiteVersion;
const EVENT_HANDLERS = new Map([
    ["auxclick", recordPointerEvent],
    ["beforeinput", recordInputEvent],
    ["change", recordChangeEvent],
    ["click", recordPointerEvent],
    ["compositionstart", recordCompositionEvent],
    ["compositionupdate", recordCompositionEvent],
    ["compositionend", recordCompositionEvent],
    ["contextmenu", recordPointerEvent],
    ["copy", recordClipboardEvent],
    ["cut", recordClipboardEvent],
    ["dblclick", recordMouseEvent],
    ["drag", recordDragEvent],
    ["dragend", recordDragEvent],
    ["dragenter", recordDragEvent],
    ["dragleave", recordDragEvent],
    ["dragover", recordDragEvent],
    ["dragstart", recordDragEvent],
    ["drop", recordDragEvent],
    ["focusin", recordFocusEvent],
    ["focusout", recordFocusEvent],
    ["gotpointercapture", recordPointerEvent],
    [
        "hashchange",
        (event) => {
            eventFrames.push([
                WINDOW_EVENTS.get(event.type),
                getUniqueSelector(event.target),
                event.isTrusted,
                event.oldURL,
                event.newURL,
                event.timeStamp,
            ]);
        },
    ],
    ["input", recordInputEvent],
    ["keydown", recordKeyboardEvent],
    ["keyup", recordKeyboardEvent],
    ["lostpointercapture", recordPointerEvent],
    ["mousedown", recordMouseEvent],
    ["mousemove", recordMouseEvent],
    ["mouseout", recordMouseEvent],
    ["mouseover", recordMouseEvent],
    ["mouseup", recordMouseEvent],
    [
        "navigate",
        (event) => {
            eventFrames.push([
                "n",
                getUniqueSelector(event.target),
                event.isTrusted,
                event.navigationType,
                event.destination.url,
                event.destination.sameDocument,
                event.userInitiated,
                event.hashChange,
                event.sourceElement
                    ? getUniqueSelector(event.sourceElement)
                    : null,
                event.timeStamp,
            ]);
        },
    ],
    ["pagehide", recordPageTransitionEvent],
    ["pageshow", recordPageTransitionEvent],
    ["paste", recordClipboardEvent],
    ["pointercancel", recordPointerEvent],
    ["pointerdown", recordPointerEvent],
    ["pointermove", recordPointerEvent],
    ["pointerout", recordPointerEvent],
    ["pointerover", recordPointerEvent],
    ["pointerup", recordPointerEvent],
    ["popstate", recordEvent],
    ["reset", recordEvent],
    ["scroll", recordScrollEvent],
    ["scrollend", recordScrollEvent],
    ["select", recordEvent],
    [
        "selectionchange",
        (event) => {
            eventFrames.push([
                "selc",
                getUniqueSelector(event.target),
                event.isTrusted,
                event.timeStamp,
            ]);
        },
    ],
    ["selectstart", recordEvent],
    [
        "submit",
        (event) => {
            eventFrames.push([
                WINDOW_EVENTS.get(event.type),
                getUniqueSelector(event.target),
                event.isTrusted,
                getUniqueSelector(event.submitter),
                event.timeStamp,
            ]);
        },
    ],
    [
        "visibilitychange",
        (event) => {
            eventFrames.push([
                WINDOW_EVENTS.get(event.type),
                getUniqueSelector(event.target),
                event.isTrusted,
                document.visibilityState,
                event.timeStamp,
            ]);

            if (document.hidden && eventFrames.length > 0) {
                flushEventFrames();
            }
        },
    ],
    [
        "wheel",
        (event) => {
            eventFrames.push([
                WINDOW_EVENTS.get(event.type),
                getUniqueSelector(event.target),
                event.isTrusted,
                event.deltaX,
                event.deltaY,
                event.deltaZ,
                event.deltaMode, // delta units: 0 pixel, 1 line, 2 page
                event.momentum,
                event.timeStamp,
            ]);
        },
    ],
]);

// Events that should be attached to window
const WINDOW_EVENTS = new Map([
    ["auxclick", "ac"],
    ["beforeinput", "bi"],
    ["change", "c"],
    ["click", "clk"],
    ["compositionstart", "cs"],
    ["compositionupdate", "cu"],
    ["compositionend", "ce"],
    ["contextmenu", "cm"],
    ["copy", "cpy"],
    ["cut", "cut"],
    ["dblclick", "dclk"],
    ["drag", "d"],
    ["dragend", "dend"],
    ["dragenter", "de"],
    ["dragleave", "dl"],
    ["dragover", "do"],
    ["dragstart", "ds"],
    ["drop", "drp"],
    ["focusin", "fi"],
    ["focusout", "fo"],
    ["gotpointercapture", "gpc"],
    ["hashchange", "hc"],
    ["input", "i"],
    ["keydown", "kd"],
    ["keyup", "ku"],
    ["lostpointercapture", "lpc"],
    ["mousedown", "md"],
    ["mousemove", "mm"],
    ["mouseout", "mout"],
    ["mouseover", "mo"],
    ["mouseup", "mu"],
    ["pagehide", "ph"],
    ["pageshow", "ps"],
    ["paste", "p"],
    ["pointercancel", "pc"],
    ["pointerdown", "pd"],
    ["pointermove", "pm"],
    ["pointerout", "pout"],
    ["pointerover", "po"],
    ["pointerup", "pu"],
    ["popstate", "pop"],
    ["reset", "r"],
    ["select", "sel"],
    ["selectstart", "sels"],
    ["submit", "sub"],
    ["visibilitychange", "vc"],
    ["wheel", "w"],
]);

// Events that need capture phase on document (for bubbling from any element)
const CAPTURE_EVENTS = ["scroll", "scrollend"];

function sendViaXHR(endpoint, content_type, source, body_data) {
    const xmlhttp = new XMLHttpRequest();
    xmlhttp.open("POST", endpoint, true);
    xmlhttp.setRequestHeader("Content-Type", content_type);
    xmlhttp.setRequestHeader("X-Source", source);
    xmlhttp.send(body_data);
}

// Cookies aren't sent on cross-origin requests, so include ours in the body.
// Only named cookies are read, as the site may have sensitive ones of its own.
function getSessionData() {
    return {
        sid: SID,
        page_id: PAGE_ID,
        // Nested because the top-level visitorId is the fingerprintJS hash
        cookies: {
            website_version: WEBSITE_VERSION,
            [cookieName]: getCookie(cookieName),
            [visitIDCookieName]: getCookie(visitIDCookieName),
            [fingerprintCookieName]: getCookie(fingerprintCookieName),
        },
    };
}

function sendData(d, endpoint) {
    const body_data = JSON.stringify({ ...d, ...getSessionData() });
    const content_type = "application/json;charset=UTF-8";

    let source = "mouseMovements";
    if ("addedFP" in d) {
        source = "addedFP";
    } else if ("result" in d) {
        source = "result";
    } else if ("fpProPlusResult" in d) {
        source = "fpProPlusResult";
    } else if ("eventFrames" in d) {
        source = "eventFrames";
    } else if (endpoint === "/start") {
        source = "start";
    } else if (endpoint === "/end") {
        source = "end";
    }

    endpoint = COLLECTION_URL + endpoint;
    const keep_alive =
        source === "result" ||
        source === "eventFrames" ||
        source === "fpProPlusResult";

    if (window.fetch) {
        // .catch for promise failures, outer try/catch for immediate fetch throws.
        try {
            fetch(endpoint, {
                method: "POST",
                body: body_data,
                headers: {
                    "Content-Type": content_type,
                    "X-Source": source,
                },
                keepalive: keep_alive,
                // "include" would fail CORS when injected into other sites
                credentials: "same-origin",
            }).catch(() => {
                sendViaXHR(endpoint, content_type, source, body_data);
            });
        } catch (e) {
            sendViaXHR(endpoint, content_type, source, body_data);
        }
    } else {
        sendViaXHR(endpoint, content_type, source, body_data);
    }
}

export function postComplete(d) {
    sendData(d, "/end");
}

function getUniqueSelector(element) {
    if (!element) return null;
    // Read id via the prototype: a <form> containing a control named "id" (or
    // "getAttribute") shadows element.id with that control.
    const id =
        element.nodeType === Node.ELEMENT_NODE
            ? Element.prototype.getAttribute.call(element, "id")
            : null;
    if (id) return `#${CSS.escape(id)}`;

    // Build path from element to root
    const path = [];
    while (element && element.nodeType === Node.ELEMENT_NODE) {
        let selector = element.tagName.toLowerCase();

        if (element.parentElement) {
            const siblings = Array.from(element.parentElement.children);
            const index = siblings.indexOf(element) + 1;
            selector += `:nth-child(${index})`;
        }

        path.unshift(selector);

        if (element.parentElement) {
            element = element.parentElement;
        } else {
            break;
        }
    }

    return path.join(" > ");
}

function getCookie(name) {
    var match = document.cookie.match(
        RegExp("(?:^|;\\s*)" + name + "=([^;]*)"),
    );
    return match ? match[1] : null;
}

function flushEventFrames() {
    const eventObject = {
        visitorId: visitorId || null,
        sourcePage: window.location.href,
        eventFrames: eventFrames,
    };
    sendData(eventObject, "/mm");
    eventFrames = [];
}

// Event recording
function recorderWrapper(event) {
    // Calls event handler, then checks if event buffer should be flushed
    if (EVENT_HANDLERS.has(event.type)) {
        EVENT_HANDLERS.get(event.type)(event);
    } else {
        console.error("Unhandled event type: " + event.type);
    }

    // Flush event frames to server if limit is reached
    if (eventFrames.length >= EVENT_FRAMES_LIMIT) {
        flushEventFrames();
    }
}

function recordEvent(event) {
    eventFrames.push([
        WINDOW_EVENTS.get(event.type),
        getUniqueSelector(event.target),
        event.isTrusted,
        event.timeStamp,
    ]);
}

function getSelectedText(element) {
    // selectionStart is only a number for text-like inputs and textareas
    if (typeof element.selectionStart === "number") {
        return element.value.slice(
            element.selectionStart,
            element.selectionEnd,
        );
    }
    return window.getSelection().toString();
}

function recordClipboardEvent(event) {
    // clipboardData is only readable on paste; copy/cut use the selection
    // clipboardData can be null on synthetic ClipboardEvents
    const val =
        event.type === "paste"
            ? (event.clipboardData?.getData("text/plain") ?? null)
            : getSelectedText(event.target);
    eventFrames.push([
        WINDOW_EVENTS.get(event.type),
        getUniqueSelector(event.target),
        event.isTrusted,
        PRIVACY ? (val?.length ?? null) : val,
        event.timeStamp,
    ]);
}

function recordInputEvent(event) {
    const el = event.target;
    let val =
        "value" in el
            ? el.value // input, textarea, select
            : el.isContentEditable
              ? el.textContent // contenteditable host
              : null;
    eventFrames.push([
        WINDOW_EVENTS.get(event.type),
        getUniqueSelector(event.target),
        event.isTrusted,
        event.inputType,
        event.isComposing,
        // val is null for non-editable targets; data is null for deletions,
        // formatting, and some paste/drop input types
        PRIVACY ? (val?.length ?? null) : val,
        PRIVACY ? (event.data?.length ?? null) : event.data,
        event.timeStamp,
    ]);
}

function recordMouseEvent(event) {
    // Mouse buttons:
    // 0 = left
    // 1 = middle/wheel
    // 2 = right
    // 3 = MB4 (back)
    // 4 = MB5 (forward)
    let eventType = WINDOW_EVENTS.get(event.type);
    const selector = getUniqueSelector(event.target);

    if (["mousemove", "mouseover", "mouseout"].includes(event.type)) {
        eventFrames.push([
            eventType,
            selector,
            event.isTrusted,
            event.altKey,
            event.ctrlKey,
            event.metaKey,
            event.shiftKey,
            event.clientX,
            event.clientY,
            event.movementX,
            event.movementY,
            ...(event.type !== "mousemove"
                ? [getUniqueSelector(event.relatedTarget)]
                : []),
            event.timeStamp,
        ]);
    } else {
        eventFrames.push([
            eventType,
            selector,
            event.isTrusted,
            event.altKey,
            event.ctrlKey,
            event.metaKey,
            event.shiftKey,
            event.button,
            event.clientX,
            event.clientY,
            event.movementX,
            event.movementY,
            ...(event.type === "dblclick" ? [getHitTestSelector(event)] : []),
            event.timeStamp,
        ]);
    }
}

// Selector of the element actually under the cursor. Differs from the event
// target when events are dispatched directly to an element (e.g. el.click()).
function getHitTestSelector(event) {
    return getUniqueSelector(
        document.elementFromPoint(event.clientX, event.clientY),
    );
}

function recordDragEvent(event) {
    eventFrames.push([
        WINDOW_EVENTS.get(event.type),
        getUniqueSelector(event.target),
        event.isTrusted,
        event.altKey,
        event.ctrlKey,
        event.metaKey,
        event.shiftKey,
        event.clientX,
        event.clientY,
        event.movementX,
        event.movementY,
        ...(event.type === "dragenter" || event.type === "dragleave"
            ? [getUniqueSelector(event.relatedTarget)]
            : []),
        // dataTransfer is null on synthetic DragEvents
        event.dataTransfer?.dropEffect ?? null,
        event.dataTransfer?.effectAllowed ?? null,
        event.timeStamp,
    ]);
}

function recordPointerEvent(event) {
    const eventType = WINDOW_EVENTS.get(event.type);
    const selector = getUniqueSelector(event.target);
    const hasButton = [
        "auxclick",
        "click",
        "contextmenu",
        "pointerdown",
        "pointerup",
    ].includes(event.type);
    // Type and selector come from the parent event, since coalesced events
    // don't reliably carry them
    const buildFrame = (e, timestamp) => [
        eventType,
        selector,
        e.isTrusted,
        e.altKey,
        e.ctrlKey,
        e.metaKey,
        e.shiftKey,
        ...(hasButton ? [e.button] : []),
        e.clientX,
        e.clientY,
        e.movementX,
        e.movementY,
        ...(event.type === "pointerover" || event.type === "pointerout"
            ? [getUniqueSelector(e.relatedTarget)]
            : []),
        ...(event.type === "click" ? [getHitTestSelector(e)] : []),
        e.pointerId,
        e.width,
        e.height,
        e.pressure,
        e.tangentialPressure,
        e.tiltX,
        e.tiltY,
        e.twist,
        e.altitudeAngle,
        e.azimuthAngle,
        e.pointerType,
        e.isPrimary,
        e.persistentDeviceId,
        timestamp,
    ];

    // getCoalescedEvents is only available in secure contexts
    if (event.type === "pointermove" && event.getCoalescedEvents) {
        const coalesced = event.getCoalescedEvents();
        // The last coalesced event usually repeats the parent. They are
        // separate objects, so compare their values.
        const last = coalesced.at(-1);
        if (
            last &&
            ["clientX", "clientY", "pressure", "tiltX", "tiltY"].every(
                (field) => last[field] === event[field],
            )
        ) {
            coalesced.pop();
        }
        for (const cEvent of coalesced) {
            // Coalesced event's timestamp
            eventFrames.push(buildFrame(cEvent, cEvent.timeStamp));
        }
    }

    eventFrames.push(buildFrame(event, event.timeStamp));
}

function recordFocusEvent(event) {
    eventFrames.push([
        WINDOW_EVENTS.get(event.type),
        getUniqueSelector(event.target),
        event.isTrusted,
        getUniqueSelector(event.relatedTarget),
        event.timeStamp,
    ]);
}

function recordKeyboardEvent(event) {
    // Don't record characters for privacy reasons if PRIVACY is enabled
    // key is undefined on Chrome autofill keydown/keyup
    const key = PRIVACY && event.key?.length === 1 ? "*" : event.key;
    eventFrames.push([
        WINDOW_EVENTS.get(event.type),
        getUniqueSelector(event.target),
        event.isTrusted,
        key,
        event.code,
        event.location, // 0 standard, 1 left, 2 right, 3 numpad
        event.ctrlKey,
        event.shiftKey,
        event.altKey,
        event.metaKey,
        event.repeat,
        event.isComposing,
        event.timeStamp,
    ]);
}

function recordCompositionEvent(event) {
    eventFrames.push([
        WINDOW_EVENTS.get(event.type),
        getUniqueSelector(event.target),
        event.isTrusted,
        PRIVACY ? (event.data?.length ?? null) : event.data,
        event.timeStamp,
    ]);
}

function recordScrollEvent(event) {
    const eventType = event.type === "scroll" ? "sc" : "se";
    const target = event.target;
    let scrolledX, scrolledY, scrolledElement;

    if (target === document || target === document.documentElement) {
        // Document/window scroll
        scrolledX = window.scrollX || document.documentElement.scrollLeft || 0;
        scrolledY = window.scrollY || document.documentElement.scrollTop || 0;
        scrolledElement = "document";
    } else {
        // Scrollable element
        scrolledX = target.scrollLeft || 0;
        scrolledY = target.scrollTop || 0;
        scrolledElement = getUniqueSelector(target);
    }

    eventFrames.push([
        eventType,
        scrolledElement,
        event.isTrusted,
        scrolledX,
        scrolledY,
        event.timeStamp,
    ]);
}

function recordChangeEvent(event) {
    const target = event.target;
    const selector = getUniqueSelector(target);
    if (target.type === "checkbox" || target.type === "radio") {
        eventFrames.push([
            "c",
            selector,
            event.isTrusted,
            target.value,
            target.checked,
            event.timeStamp,
        ]);
    } else {
        eventFrames.push([
            "c",
            selector,
            event.isTrusted,
            PRIVACY ? target.value.length : target.value,
            null,
            event.timeStamp,
        ]);
    }
}

function recordPageTransitionEvent(event) {
    eventFrames.push([
        WINDOW_EVENTS.get(event.type),
        getUniqueSelector(event.target),
        event.isTrusted,
        event.persisted,
        event.timeStamp,
    ]);

    if (event.type === "pagehide" && eventFrames.length > 0) {
        flushEventFrames();
    }
}

// Record the page's time origin once so event timeStamps (relative to it) can
// be aligned across pages
if (WEBSITE_VERSION !== testVersion) {
    eventFrames.push(["to", window.location.href, performance.timeOrigin]);
}

// crypto.randomUUID only exists in secure contexts (HTTPS/localhost);
// getRandomValues works everywhere
function generateUUID() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; // version 4
    b[8] = (b[8] & 0x3f) | 0x80; // variant 10
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Set session ID cookie
if (!getCookie(cookieName)) {
    var now = new Date();
    var time = now.getTime();
    var expireTime = time + 3000000 * 3600;
    now.setTime(expireTime);

    document.cookie =
        cookieName +
        "=" +
        generateUUID() +
        ";expires=" +
        now.toUTCString() +
        ";path=/";
}

// Set visit ID cookie every new visit
var now = new Date();
var time = now.getTime();
var expireTime = time + 3000000 * 3600;
now.setTime(expireTime);

document.cookie =
    visitIDCookieName +
    "=" +
    `${getCookie(cookieName)}-${Date.now()}` +
    ";expires=" +
    now.toUTCString() +
    ";path=/";

// Attach window event listeners
// Enable `capture: true` to record event during capture phase and avoid tricks
// to stop event propagation.
if (WEBSITE_VERSION !== testVersion) {
    for (const eventType of WINDOW_EVENTS.keys()) {
        if (EVENT_HANDLERS.has(eventType)) {
            window.addEventListener(eventType, recorderWrapper, {
                passive: true,
                // capture: true
            });
        }
    }

    // Attach capture listeners for scroll events (captures scroll on any element)
    CAPTURE_EVENTS.forEach((eventType) => {
        if (EVENT_HANDLERS.has(eventType)) {
            window.addEventListener(eventType, recorderWrapper, {
                passive: true,
                capture: true,
            });
        }
    });

    // Selectionchange fires on document and doesn't bubble
    document.addEventListener("selectionchange", recorderWrapper, {
        passive: true,
    });

    // Navigate fires on window.navigation instead of window
    window.navigation?.addEventListener("navigate", recorderWrapper);

    // Add event recording code on window load
    // Periodically flush event frames
    window.addEventListener("load", () => {
        // Send event frames every 500ms
        setInterval(() => {
            if (eventFrames.length > 0) {
                flushEventFrames();
            }
        }, 500);
    });

    // Flush event frames when user navigates away
    window.addEventListener("beforeunload", () => {
        if (eventFrames.length > 0) {
            flushEventFrames();
        }
    });
}

// const websiteVersion = location.pathname.split("/")[1] || "";
// if (websiteVersion === countWebsiteVersion) {
//     if (!("forums" in localStorage)) {
//         localStorage.setItem("forums", 0);
//     }
//     if (!("flights" in localStorage)) {
//         localStorage.setItem("flights", 0);
//     }
//     if (!("sort" in localStorage)) {
//         localStorage.setItem("sort", 0);
//     }
//     if (!("shop" in localStorage)) {
//         localStorage.setItem("shop", 0);
//     }
// }

// export async function redirectToCompletionPage(task) {
//     const websiteVersion = location.pathname.split("/")[1] || "";
//     if (websiteVersion === countWebsiteVersion) {
//         await new Promise((res) => setTimeout(res, 500));
//         window.location.href =
//             "/" + websiteVersion + "/completion?task=" + task;
//     }
// }

// Fingerprinting code
const fpPromise = import(`${BASE_URL}/js/flib.js`).then((FingerprintJS) =>
    FingerprintJS.load(),
);

fpPromise
    .then((fp) => fp.get())
    .then((result) => {
        const now = new Date();
        const expireTime = now.getTime() + 3000000 * 3600;
        now.setTime(expireTime);
        document.cookie =
            fingerprintCookieName +
            "=" +
            result.visitorId +
            ";expires=" +
            now.toUTCString() +
            ";path=/";
        const fpObject = {
            sourcePage: window.location.href,
            result: result,
        };
        sendData(fpObject, "/fp");
        visitorId = result.visitorId;
    });

// No creep.js or fingerprint pro plus with privacy flag on
if (!PRIVACY) {
    import(`${BASE_URL}/js/creep.min.js`)
        .then(({ additionalCreep }) => additionalCreep())
        .then((addedFP) => {
            const fpObject = {
                sourcePage: window.location.href,
                addedFP: addedFP,
            };
            sendData(fpObject, "/fp");
        })
        .catch((e) => console.error("creep failed to load:", e));

    for (const element of [
        ...document.querySelectorAll('[id]:not([id=""])'),
    ].map((el) => el.id)) {
        if (element.toLowerCase().includes("codex")) {
            console.log("Potential ChatGPT element detected: ", element);
        }
    }

    // Initialize the agent at application startup.
    const fpProPlusPromise =
        import("https://fpjscdn.net/v4/saOIPlY4iBTbESEJgNSd").then(
            (Fingerprint) => Fingerprint.start(),
        );

    // Get the visitor and event identifier when you need it.
    fpProPlusPromise
        .then((fp) => fp.get())
        .then((result) => {
            const fpObject = {
                sourcePage: window.location.href,
                fpProPlusResult: result,
            };
            sendData(fpObject, "/fp");
        })
        .catch((e) => console.error("FP Pro failed:", e));
}
