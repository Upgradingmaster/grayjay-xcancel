// ============================================================
// X / Twitter plugin for Grayjay via xcancel.com (Nitter)
// ============================================================

const PLATFORM = "X";
const BASE_URL  = "https://xcancel.com";

// Matches user profile URLs from xcancel.com, x.com, or twitter.com.
// Also tolerates /media, /with_replies, /likes sub-paths.
const RE_CHANNEL = /^https?:\/\/(?:xcancel\.com|x\.com|twitter\.com)\/([A-Za-z0-9_]{1,15})(?:\/(?:media|with_replies|likes)?)?\/?(?:\?.*)?$/;

// Matches individual tweet (status) URLs.
const RE_STATUS = /^https?:\/\/(?:xcancel\.com|x\.com|twitter\.com)\/[A-Za-z0-9_]{1,15}\/status\/(\d+)/;

let _config   = null;
let _settings = {};

// ============================================================
// URL helpers
// ============================================================

function toXcancelUrl(url) {
    return url.replace(/^https?:\/\/(?:x\.com|twitter\.com)/, BASE_URL);
}

function extractUsername(url) {
    const m = /^https?:\/\/(?:xcancel\.com|x\.com|twitter\.com)\/([A-Za-z0-9_]{1,15})/.exec(url);
    return m ? m[1] : null;
}

function extractTweetId(url) {
    const m = /\/status\/(\d+)/.exec(url);
    return m ? m[1] : null;
}

function parseUnixDate(str) {
    try { return Math.floor(new Date(str).getTime() / 1000); }
    catch(e) { return 0; }
}

function stripTags(html) {
    return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

// ============================================================
// Minimal RSS / XML parser (regex-based, no external deps)
// ============================================================

/**
 * Extract the text content of the first occurrence of `tag` in `xml`.
 * Handles both plain text and CDATA-wrapped content.
 * `tag` may contain a namespace prefix such as "dc:creator".
 */
function extractTag(xml, tag) {
    const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    // Prefer the explicit CDATA form first to avoid greedy cross-match.
    const cdataRe = new RegExp(
        "<" + esc + "(?:\\s[^>]*)?><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/" + esc + ">",
        "i"
    );
    let m = cdataRe.exec(xml);
    if (m) return m[1].trim();

    const plainRe = new RegExp(
        "<" + esc + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/" + esc + ">",
        "i"
    );
    m = plainRe.exec(xml);
    return m ? m[1].trim() : "";
}

/**
 * Extract the value of `attr` from the first occurrence of `tag` in `xml`.
 */
function extractAttr(xml, tag, attr) {
    const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(
        "<" + esc + "(?:[^>]*\\s" + attr + "=[\"']([^\"']*)[\"'])[^>]*>",
        "i"
    );
    const m = re.exec(xml);
    return m ? m[1] : "";
}

/** Return an array of raw XML strings, one per <item>…</item> block. */
function extractRSSItems(xml) {
    const items = [];
    const re = /<item>([\s\S]*?)<\/item>/g;
    let m;
    while ((m = re.exec(xml)) !== null) items.push(m[1]);
    return items;
}

/**
 * Pull channel-level metadata (title, description, avatar URL) from the RSS
 * document.  We strip <item> blocks first so item data doesn't bleed through.
 */
function extractChannelMeta(xml) {
    const noItems = xml.replace(/<item>[\s\S]*?<\/item>/g, "");
    const imgBlock = /<image>([\s\S]*?)<\/image>/i.exec(noItems);
    let avatarUrl = imgBlock ? extractTag(imgBlock[1], "url") : "";
    if (avatarUrl && avatarUrl.startsWith("/")) avatarUrl = BASE_URL + avatarUrl;
    return {
        title:       extractTag(noItems, "title").split(" / ")[0].trim(),
        description: extractTag(noItems, "description"),
        avatarUrl
    };
}

/**
 * Parse a single RSS <item> block into a plain data object.
 */
function parseRSSItem(itemXml) {
    let link = extractTag(itemXml, "link") || extractTag(itemXml, "guid");
    // Prefer the xcancel.com form of the URL.
    link = toXcancelUrl(link);

    let thumbUrl = extractAttr(itemXml, "media:thumbnail", "url")
                || extractAttr(itemXml, "media:content", "url");
    if (thumbUrl && thumbUrl.startsWith("/")) thumbUrl = BASE_URL + thumbUrl;

    const desc = extractTag(itemXml, "description");

    // Detect video from the description HTML or media:content medium attribute.
    const hasVideo = desc.includes("<video") ||
                     extractAttr(itemXml, "media:content", "medium") === "video";

    return {
        title:    extractTag(itemXml, "title"),
        link,
        pubDate:  extractTag(itemXml, "pubDate"),
        creator:  extractTag(itemXml, "dc:creator"),
        desc,
        thumbUrl,
        hasVideo
    };
}

// ============================================================
// HTTP helper
// ============================================================

function httpGet(url) {
    const resp = http.GET(
        url,
        {
            "User-Agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36",
            "Accept":     "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.5"
        },
        false
    );
    if (!resp.isOk) {
        throw new ScriptException("HTTP " + resp.code + " fetching: " + url);
    }
    return resp.body;
}

// ============================================================
// PlatformVideo factory
// ============================================================

function buildPlatformVideo(item, username, avatarUrl) {
    const url  = item.link || (BASE_URL + "/" + username);
    const id   = extractTweetId(url) || url;
    const name = item.title || stripTags(item.desc).substring(0, 100) || "Tweet";

    return new PlatformVideo({
        id:         new PlatformID(PLATFORM, id, _config.id),
        name,
        thumbnails: new Thumbnails(item.thumbUrl ? [new Thumbnail(item.thumbUrl, 0)] : []),
        author:     new PlatformAuthorLink(
                        new PlatformID(PLATFORM, username, _config.id),
                        username,
                        BASE_URL + "/" + username,
                        avatarUrl || ""
                    ),
        datetime:   parseUnixDate(item.pubDate),
        duration:   -1,
        viewCount:  -1,
        url,
        isLive:     false,
        shareUrl:   url
    });
}

// ============================================================
// Pager implementations
// ============================================================

class XChannelPager extends VideoPager {
    constructor(username, mediaOnly) {
        let results   = [];
        let avatarUrl = "";
        try {
            const path = mediaOnly ? "/media" : "";
            const xml  = httpGet(`${BASE_URL}/${username}${path}/rss`);
            const meta = extractChannelMeta(xml);
            avatarUrl  = meta.avatarUrl;
            results    = extractRSSItems(xml).map(itemXml =>
                buildPlatformVideo(parseRSSItem(itemXml), username, avatarUrl)
            );
        } catch(e) {
            // Return empty list on network / parsing failure.
        }
        super(results, false);
    }

    nextPage() {
        return new VideoPager([], false);
    }
}

class XSearchPager extends VideoPager {
    constructor(query, videosOnly) {
        let results = [];
        try {
            const filter = videosOnly ? "videos" : "tweets";
            const url    = `${BASE_URL}/search/rss?q=${encodeURIComponent(query)}&f=${filter}`;
            const xml    = httpGet(url);
            results      = extractRSSItems(xml).map(itemXml => {
                const item     = parseRSSItem(itemXml);
                const username = extractUsername(item.link) || "unknown";
                return buildPlatformVideo(item, username, "");
            });
        } catch(e) {
            // Return empty list on failure.
        }
        super(results, false);
    }

    nextPage() {
        return new VideoPager([], false);
    }
}

// ============================================================
// Content detail extraction (scrapes the tweet page)
// ============================================================

function buildVideoDetails(url) {
    const html   = httpGet(url);
    const parser = new DOMParser();
    const doc    = parser.parseFromString(html, "text/html");

    // ── Thumbnail ──────────────────────────────────────────
    const ogImg    = doc.querySelector('meta[property="og:image"]');
    const thumbUrl = ogImg ? (ogImg.getAttribute("content") || "") : "";

    // ── Tweet text ─────────────────────────────────────────
    // Try several Nitter layout variants.
    const textEl   = doc.querySelector(".tweet-content")
                  || doc.querySelector(".main-tweet .tweet-body")
                  || doc.querySelector(".tweet-body");
    const tweetText = textEl ? textEl.textContent.trim() : "";

    // ── Author ─────────────────────────────────────────────
    const username  = extractUsername(url) || "unknown";
    const avatarEl  = doc.querySelector(".main-tweet .avatar img")
                   || doc.querySelector(".tweet-header .avatar img");
    let avatarUrl   = avatarEl ? (avatarEl.getAttribute("src") || "") : "";
    if (avatarUrl.startsWith("/")) avatarUrl = BASE_URL + avatarUrl;

    // ── Date/time ──────────────────────────────────────────
    const dateEl   = doc.querySelector(".tweet-date a") || doc.querySelector("time");
    let   datetime = 0;
    if (dateEl) {
        const dt = dateEl.getAttribute("title") || dateEl.getAttribute("datetime") || "";
        if (dt) datetime = parseUnixDate(dt);
    }

    // ── Video sources ──────────────────────────────────────
    const sources    = [];
    const sourceEls  = doc.querySelectorAll("video source");
    for (let i = 0; i < sourceEls.length; i++) {
        let src  = sourceEls[i].getAttribute("src")  || "";
        const type = sourceEls[i].getAttribute("type") || "";
        if (!src) continue;
        if (src.startsWith("/")) src = BASE_URL + src;

        if (type === "application/x-mpegURL" || src.includes(".m3u8")) {
            sources.push(new HLSSource({
                name:     "HLS",
                url:      src,
                duration: 0,
                priority: true
            }));
        } else {
            sources.push(new VideoUrlSource({
                name:      "Video",
                url:       src,
                container: "video/mp4",
                codec:     "h264",
                duration:  0,
                bitrate:   0,
                width:     0,
                height:    0
            }));
        }
    }

    const tweetId = extractTweetId(url);
    const name    = tweetText.substring(0, 100) || "Tweet";

    return new PlatformVideoDetails({
        id:          new PlatformID(PLATFORM, tweetId || url, _config.id),
        name,
        thumbnails:  new Thumbnails(thumbUrl ? [new Thumbnail(thumbUrl, 0)] : []),
        author:      new PlatformAuthorLink(
                         new PlatformID(PLATFORM, username, _config.id),
                         username,
                         BASE_URL + "/" + username,
                         avatarUrl
                     ),
        datetime,
        duration:    sources.length > 0 ? 0 : -1,
        viewCount:   -1,
        url,
        isLive:      false,
        shareUrl:    url,
        description: tweetText,
        video:       new VideoSourceDescriptor(sources),
        rating:      new RatingLikes(0)
    });
}

// ============================================================
// Plugin source object — consumed by the Grayjay runtime
// ============================================================

const source = {

    // ── Lifecycle ──────────────────────────────────────────

    enable(conf, settings, savedState) {
        _config   = conf;
        _settings = settings || {};
    },

    disable() {},

    saveState() { return null; },

    // ── Home feed ──────────────────────────────────────────
    // X has no anonymous home feed, so return empty.

    getHome() {
        return new VideoPager([], false);
    },

    // ── Search ────────────────────────────────────────────

    getSearchCapabilities() {
        return new ResultCapabilities(
            [Type.Feed.Mixed],
            [Type.Order.Chronological],
            []
        );
    },

    searchSuggestions(query) {
        return [];
    },

    search(query, type, order, filters, continuationToken) {
        const videosOnly = _settings.searchVideosOnly === true || _settings.searchVideosOnly === "true";
        return new XSearchPager(query, videosOnly);
    },

    searchChannels(query, continuationToken) {
        return new ChannelPager([], false);
    },

    // ── Channels ──────────────────────────────────────────

    isChannelUrl(url) {
        return RE_CHANNEL.test(url);
    },

    getChannel(url) {
        const username = extractUsername(url);
        if (!username) throw new ScriptException("Cannot extract username from: " + url);

        const xml  = httpGet(`${BASE_URL}/${username}/rss`);
        const meta = extractChannelMeta(xml);

        return new PlatformChannel({
            id:          new PlatformID(PLATFORM, username, _config.id),
            name:        meta.title || username,
            thumbnail:   meta.avatarUrl,
            banner:      "",
            subscribers: 0,
            description: meta.description || "",
            url:         `${BASE_URL}/${username}`
        });
    },

    getChannelContentsCapabilities() {
        return new ResultCapabilities(
            [Type.Feed.Mixed],
            [Type.Order.Chronological],
            []
        );
    },

    getChannelContents(url, type, order, filters, continuationToken) {
        const username  = extractUsername(url);
        if (!username) throw new ScriptException("Cannot extract username from: " + url);
        const mediaOnly = _settings.mediaOnly !== false && _settings.mediaOnly !== "false";
        return new XChannelPager(username, mediaOnly);
    },

    // ── Content details ───────────────────────────────────

    isContentDetailsUrl(url) {
        return RE_STATUS.test(url);
    },

    getContentDetails(url) {
        return buildVideoDetails(toXcancelUrl(url));
    }
};
