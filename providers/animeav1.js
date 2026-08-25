var streamLabels = (function(){try{return require("./stream_labels.js")}catch(e){return null}})();
var buildStreamLabel = streamLabels ? streamLabels.buildStreamLabel : function(s,pn) {
 var q = s.quality||"HD", sr = s.serverName||s.serverLabel||s.servername||"";
 var l = s.lang||s.language||s.audio||"Latino", r = s.isReal===true;
 return {name: pn+" - "+q+(r?" ✅":""), title: l+" - "+sr, quality: q, _resWeight:0, _sizeWeight:0};
};

const cheerio = require("cheerio-without-node-native");
const { chooseBestCandidate, buildSearchQueries } = require("./title_matcher.js");
const { enrichAnimeAliases } = require("./anime_metadata.js");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const HTML_HEADERS_RESOLVER = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
};

const SKIP_HOSTS = [
    "embedsb.com", "streamsb.net", "sbplay.org",
    "hqq.tv", "my.mail.ru",
    "animeav1.uns.bio",  // UPNShare — unresolvable
    "terabox.com", "1fichier.com",
    "luluvdo.com", "lulustream.com",
];

const EMBED_SAFE_PATTERNS = [
    "mp4upload.com", "streamtape.com", "yourupload.com",
    "ok.ru", "odnoklassniki.ru", "uqload.is", "uqload.co",
    "streamwish", "strwish", "embedwish", "awish", "wishfast",
    "sfastwish", "hanerix", "hglink", "dhcplay",
    "filemoon", "bysesukior", "moonembed", "fmoon",
    "vidhide", "filelions",
    "mixdrop",
    "voe.sx", "voe",
    "zilla-networks",  // HLS player
];

async function fetchText(url, headers = HTML_HEADERS_RESOLVER) {
    try {
        const resp = await fetch(url, { headers });
        if (resp.status === 404) return "DEAD";
        const text = await resp.text();
        const lower = text.toLowerCase();
        if (lower.includes("file was deleted") || 
            lower.includes("no longer exists") || 
            lower.includes("file not found") || 
            lower.includes("content restricted") ||
            lower.includes("file was locked") ||
            text.length < 100) {
            return "DEAD";
        }
        return text;
    } catch (e) { return null; }
}

function normalizeExtractedUrl(value) {
    if (!value || typeof value !== "string") return null;
    return value.replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/&amp;/g, "&")
        .replace(/%3A/gi, ":").replace(/%2F/gi, "/").replace(/%3F/gi, "?").replace(/%3D/gi, "=").trim();
}

function findFirstUrl(payload, patterns) {
    if (!payload || typeof payload !== "string") return null;
    for (const pattern of patterns) {
        try {
            const match = payload.match(pattern);
            if (match && match[1]) { const c = normalizeExtractedUrl(match[1]); if (c) return c; }
        } catch (_e) {}
    }
    return null;
}

function isLikelyVideoUrl(url) {
    if (!url || typeof url !== "string") return false;
    const lower = url.toLowerCase();
    for (const p of ["cloudflareinsights","google-analytics","googletagmanager","facebook.net","beacon.min.js",".js?","analytics","pixel","bigbuckbunny","test-videos","sample-video","placeholder"]) {
        if (lower.includes(p)) return false;
    }
    return /\.(mp4|m3u8)$/i.test(url) || lower.includes("video") || lower.includes("stream") || lower.includes(".mp4") || lower.includes(".m3u8");
}

async function resolveUrl(serverName, embedUrl) {
    if (!embedUrl) return null;
    if (embedUrl.includes("mega.nz") || embedUrl.includes("mega.co")) return null;
    const name = serverName.toLowerCase();
    let resolved = null;
    try {
        if (name.includes("yourupload")) {
            const html = await fetchText(embedUrl);
            if (html === "DEAD") return "DEAD";
            if (html) { const m = /property\s*=\s*"og:video"/g.exec(html); if (m) { const v = /content\s*=\s*"(\S+)"/g.exec(html.substring(m.index)); if (v) resolved = v[1]; } }
        } else if (name.includes("mp4upload")) {
            const html = await fetchText(embedUrl);
            if (html === "DEAD") return "DEAD";
            if (html) { const m = /<script(?:.|\n)+?src:(?:.|\n)*?"(.+?\.mp4)"/g.exec(html); if (m) resolved = m[1]; }
        } else if (name.includes("voe")) {
            let html = await fetchText(embedUrl);
            if (html === "DEAD") return "DEAD";
            if (html) { const r = html.match(/window\.location\.href\s*=\s*['"](https?:\/\/[^'"]+)['"]]/i); if (r) html = await fetchText(r[1]); }
            if (html === "DEAD") return "DEAD";
            if (html) resolved = findFirstUrl(html, [/sources?\s*:\s*\[\s*\{[^}]*src\s*:\s*["']([^"']+)["']/i, /"file"\s*:\s*"([^"]+)"/i, /(https?:\/\/[^\s"'<>]+\.(?:mp4|m3u8)[^\s"'<>]*)/i]);
            if (!isLikelyVideoUrl(resolved)) resolved = null;
        } else if (name.includes("vidhide")) {
            const html = await fetchText(embedUrl);
            if (html === "DEAD") return "DEAD";
            if (html) resolved = findFirstUrl(html, [/sources?\s*:\s*\[\s*\{[^}]*(?:file|src)\s*:\s*["'](https?:\/\/[^"']+)["']/i, /"file"\s*:\s*"([^"]+)"/i, /"source"\s*:\s*"([^"]+)"/i, /file\s*:\s*'([^']+)'/i]);
            if (!isLikelyVideoUrl(resolved)) resolved = null;
        } else if (name.includes("okru") || name.includes("ok.ru") || name.includes("odnoklassniki")) {
            const html = await fetchText(embedUrl);
            if (html === "DEAD") return "DEAD";
            if (html) resolved = findFirstUrl(html, [/"metadata"\s*:\s*\{[^}]*"url"\s*:\s*"([^"]+)"/i, /flashvars\s*=\s*\{[^}]*src\s*:\s*"([^"]+)"/i, /videoUrl\s*=\s*"([^"]+)"/i]);
            if (!isLikelyVideoUrl(resolved)) resolved = null;
        } else if (name.includes("streamtape")) {
            const html = await fetchText(embedUrl, { "Referer": BASE_URL + "/" });
            if (html === "DEAD") return "DEAD";
            if (html) {
                const linkMatch = html.match(/getElementById\(['"]robotlink['"]\)\.innerHTML\s*=\s*(['"][^'"]+['"])\s*\+\s*\((['"][^'"]+['"])\)(?:\.substring\((\d+)\))?(?:\.substring\((\d+)\))?/);
                if (linkMatch) {
                    const prefix = linkMatch[1].replace(/['"]/g, '');
                    let mainStr = linkMatch[2].replace(/['"]/g, '');
                    const sub1 = linkMatch[3] ? parseInt(linkMatch[3], 10) : 0;
                    const sub2 = linkMatch[4] ? parseInt(linkMatch[4], 10) : 0;
                    if (sub1) mainStr = mainStr.substring(sub1);
                    if (sub2) mainStr = mainStr.substring(sub2);
                    const finalPath = prefix + mainStr;
                    if (finalPath.startsWith('//')) {
                        resolved = `https:${finalPath}`;
                    } else if (finalPath.startsWith('/streamtape.com/')) {
                        resolved = `https:/${finalPath}`;
                    } else {
                        resolved = `https://streamtape.com${finalPath.startsWith('/') ? '' : '/'}${finalPath}`;
                    }
                } else {
                    const rb = html.match(/id=["']robotlink["'][^>]*>([^<]+)</);
                    if (rb) {
                        const path = rb[1].trim();
                        if (path.startsWith('//')) {
                            resolved = `https:${path}`;
                        } else if (path.startsWith('/streamtape.com/')) {
                            resolved = `https:/${path}`;
                        } else {
                            resolved = `https://streamtape.com${path.startsWith('/') ? '' : '/'}${path}`;
                        }
                    }
                }
                if (resolved && !resolved.includes('streamtape')) resolved = null;
            }
        } else if (name.includes("filemoon")) {
            // Filemoon clones are React SPAs — skip at host level, but keep branch for name matching
            resolved = null;
        } else if (name.includes("streamwish") || name === "sw") {
            const html = await fetchText(embedUrl);
            if (html === "DEAD") return "DEAD";
            if (html) {
                const m = html.match(/(https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)/i);
                if (m && !m[1].startsWith("blob:")) { resolved = m[1]; }
                else {
                    resolved = findFirstUrl(html, [/(https?:[^\s"']+\.m3u8[^\s"']*)/i, /file\s*:\s*["'](https?:[^\s"']+)["']/i, /"file"\s*:\s*"([^"]+)"/i]);
                    if (!resolved || resolved.startsWith("blob:") || !isLikelyVideoUrl(resolved)) resolved = null;
                }
            }
        } else if (name.includes("pdrain") || name.includes("pixeldrain")) {
            const mm = /(.+?:\/\/.+?)\/.+?\/(.+?)(?:\?embed)?$/.exec(embedUrl);
            if (mm) resolved = `${mm[1]}/api/file/${mm[2]}`;
        } else if (name.includes("hls")) {
            if (embedUrl.includes("/play/") || embedUrl.includes("/m3u8/")) resolved = embedUrl.replace("/play/", "/m3u8/");
        }
    } catch (err) {}
    if (resolved && (resolved.includes("mega.nz") || resolved.includes("mega.co"))) return null;
    return resolved;
}

const TMDB_KEY = "439c478a771f35c05022f9feabcca01c";
const BASE_URL = "https://animeav1.com";

const HEADERS = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
    "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    "Referer": BASE_URL + "/"
};

function cleanTitle(title) {
    if (!title) return "";
    return title.toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9\s]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

async function getTmdbTitles(tmdbId, type) {
    let titleEsES = null;
    let titleEsMX = null;
    let titleOriginal = null;
    let titleEn = null;
    let year = null;
    
    try {
        const res = await fetch(`https://api.themoviedb.org/3/${type}/${tmdbId}?api_key=${TMDB_KEY}&language=es-ES`).then(r => r.json());
        titleEsES = type === "movie" ? res.title : res.name;
        titleOriginal = type === "movie" ? res.original_title : res.original_name;
        const dateStr = type === "movie" ? res.release_date : res.first_air_date;
        if (dateStr) {
            year = dateStr.split("-")[0];
        }
    } catch (e) {
        console.error("[AnimeAV1] TMDB es-ES error:", e.message);
    }
    
    try {
        const res = await fetch(`https://api.themoviedb.org/3/${type}/${tmdbId}?api_key=${TMDB_KEY}&language=es-MX`).then(r => r.json());
        titleEsMX = type === "movie" ? res.title : res.name;
    } catch (e) {
        console.error("[AnimeAV1] TMDB es-MX error:", e.message);
    }
    
    try {
        const res = await fetch(`https://api.themoviedb.org/3/${type}/${tmdbId}?api_key=${TMDB_KEY}&language=en-US`).then(r => r.json());
        titleEn = type === "movie" ? res.title : res.name;
    } catch (e) {
        console.error("[AnimeAV1] TMDB en-US error:", e.message);
    }
    
    return { titleEsES, titleEsMX, titleOriginal, titleEn, year };
}

function generateQueries(info) {
    const queries = [];
    const addQuery = (q) => {
        if (!q) return;
        const cleanQ = q.replace(/[,;.:!\?]/g, "").replace(/\s+/g, " ").trim();
        queries.push(cleanQ);
        
        const stripped = cleanQ.replace(/^(the|los|las|el|la|lo|un|una|unos|unas)\s+/i, "");
        if (stripped !== cleanQ) {
            queries.push(stripped);
        }
    };
    
    if (info.titleEsMX) addQuery(info.titleEsMX);
    if (info.titleEsES && info.titleEsES !== info.titleEsMX) addQuery(info.titleEsES);
    if (info.titleEn) addQuery(info.titleEn);
    if (info.titleOriginal) addQuery(info.titleOriginal);
    
    return [...new Set(queries)];
}

async function searchOnSite(query) {
    try {
        const url = `${BASE_URL}/catalogo?search=${encodeURIComponent(query)}`;
        const res = await fetch(url, { headers: HEADERS });
        if (!res.ok) return [];
        const html = await res.text();
        const $ = cheerio.load(html);
        const results = [];
        const seen = new Set();

        const addCandidate = (anchor, container) => {
            const href = ($(anchor).attr("href") || "").split("?")[0].replace(/\/+$/, "");
            const m = href.match(/^\/media\/([^/]+)$/);
            if (!m) return; // catalog entries only, never episode links
            const slug = m[1];
            if (!slug || seen.has(slug)) return;

            const card = container && $(container).length ? $(container) : $(anchor).closest("article");
            let title = card.find("header h3, h3, h2, h4").first().text().trim();
            if (!title) title = $(anchor).find("h3,h2,h4").first().text().trim();
            if (!title) title = $(anchor).text().replace(/\s+/g, " ").replace(/^ver\s+/i, "").trim();
            if (!title) return;

            const cardText = card.text().replace(/\s+/g, " ").trim();
            let type = "";
            const typeMatch = cardText.match(/\b(TV Anime|Pel[ií]cula|Movie|Especial|Special|OVA|ONA)\b/i);
            if (typeMatch) type = typeMatch[1];

            seen.add(slug);
            results.push({ slug, title, type });
        };

        // Primary parser: resilient to layout/class changes as long as catalog cards remain <article>.
        $("article").each((_, el) => {
            const anchor = $(el).find('a[href^="/media/"]').first();
            if (anchor.length) addCandidate(anchor, el);
        });

        // Fallback for a future AnimeAV1 layout without <article> cards.
        if (!results.length) {
            $('a[href^="/media/"]').each((_, el) => addCandidate(el, $(el).closest("article,li,section,div")));
        }

        console.log(`[AnimeAV1] Search returned ${results.length} catalog candidates for "${query}"`);
        return results;
    } catch (e) {
        console.error(`[AnimeAV1] Search site error for "${query}":`, e.message);
        return [];
    }
}

/**
 * Find direct sequel links from an AnimeAV1 media page.
 * AnimeAV1 frequently stores each anime season as a separate media entry
 * with a completely different subtitle, so title matching alone is not enough.
 */
function parseDirectSequels(html, currentSlug) {
    if (!html || html === "DEAD") return [];
    const $ = cheerio.load(html);
    const out = [];
    const seen = new Set();

    $('a[href^="/media/"]').each((_, el) => {
        const rawHref = ($(el).attr('href') || '').split('?')[0].replace(/\/+$/, '');
        const m = rawHref.match(/^\/media\/([^/]+)$/);
        if (!m) return; // exclude episode links /media/slug/1

        const slug = m[1];
        if (!slug || slug === currentSlug || seen.has(slug)) return;

        // Use the smallest nearby container that clearly labels this card as a sequel.
        let node = $(el);
        let relation = '';
        let localText = '';
        for (let depth = 0; depth < 4; depth++) {
            const text = node.text().replace(/\s+/g, ' ').trim();
            const hasSequel = /\bsecuela\b/i.test(text);
            const hasPrequel = /\bprecuela\b/i.test(text);
            if (hasSequel && !hasPrequel) {
                relation = 'sequel';
                localText = text;
                break;
            }
            node = node.parent();
            if (!node.length) break;
        }
        if (relation !== 'sequel') return;

        const title = ($(el).find('h1,h2,h3,h4').first().text() || $(el).text() || localText)
            .replace(/\s+/g, ' ')
            .replace(/^ver\s+/i, '')
            .trim();

        seen.add(slug);
        out.push({ slug, title, relation: 'sequel' });
    });

    return out;
}

async function findDirectSequel(media) {
    if (!media || !media.slug) return null;
    try {
        const pageUrl = `${BASE_URL}/media/${media.slug}`;
        console.log(`[AnimeAV1] Following relations from: ${pageUrl}`);
        const html = await fetchText(pageUrl, HEADERS);
        if (!html || html === 'DEAD') return null;
        const sequels = parseDirectSequels(html, media.slug);
        if (!sequels.length) {
            console.log(`[AnimeAV1] No direct sequel relation found for ${media.slug}`);
            return null;
        }
        // A media entry normally has one direct sequel. Prefer the first relation card.
        const next = sequels[0];
        console.log(`[AnimeAV1] Direct sequel: ${media.slug} -> ${next.slug} (${next.title || 'untitled'})`);
        return next;
    } catch (e) {
        console.error(`[AnimeAV1] Relation traversal error for ${media.slug}:`, e.message);
        return null;
    }
}

async function followSeasonChain(baseMedia, targetSeason) {
    const seasonNumber = Number(targetSeason || 1);
    if (!baseMedia || seasonNumber <= 1) return baseMedia;

    let current = baseMedia;
    for (let currentSeason = 2; currentSeason <= seasonNumber; currentSeason++) {
        const next = await findDirectSequel(current);
        if (!next) return null;
        current = next;
    }
    return current;
}

async function findAnimeBySearch(matchTitles, mediaType, season, expectedYear) {
    const uniqueQueries = buildSearchQueries(matchTitles, season);
    let matchedAnime = null;
    let bestScore = -1;

    for (const q of uniqueQueries) {
        console.log(`[AnimeAV1] Searching with query: "${q}"`);
        const results = await searchOnSite(q);
        const match = chooseBestCandidate(results, matchTitles, {
            mediaType,
            season,
            expectedYear,
            provider: "AnimeAV1",
            minScore: 45
        });
        if (match.result && match.score > bestScore) {
            matchedAnime = match.result;
            bestScore = match.score;
        }
    }

    return { matchedAnime, bestScore };
}

/**
 * Parse AnimeAV1 server data from SvelteKit devalue format.
 * The site migrated to SvelteKit — data is in /media/{slug}/{ep}/__data.json
 * Format: flattened array where data[0] is a schema mapping field→index.
 */
function parseDevalueData(dataArray) {
    if (!Array.isArray(dataArray) || dataArray.length < 2) return [];
    
    const schema = dataArray[0];  // {media: 1, embeds: 56, episode: 53, ...}
    const servers = [];
    
    // Helper: resolve a devalue reference (walk numeric indices)
    const resolve = (idx) => {
        if (typeof idx !== 'number' || idx >= dataArray.length) return null;
        return dataArray[idx];
    };
    
    // Extract servers from embeds/dowbloads > SUB/DUB arrays
    const extractLang = (langKey) => {
        const langIdx = schema[langKey];  // e.g. embeds=56, downloads=70
        if (typeof langIdx !== 'number') return;
        
        const langObj = resolve(langIdx);  // {SUB: 57} or {SUB: 57, DUB: ...}
        if (!langObj || typeof langObj !== 'object') return;
        
        for (const [lang, arrIdx] of Object.entries(langObj)) {
            if (typeof arrIdx !== 'number') continue;
            const arr = resolve(arrIdx);
            if (!Array.isArray(arr)) continue;
            
            const isDub = lang.toUpperCase() === 'DUB';
            for (const serverIdx of arr) {
                if (typeof serverIdx !== 'number') continue;
                const serverObj = resolve(serverIdx);
                if (!serverObj || typeof serverObj !== 'object') continue;
                
                const serverIdx2 = serverObj.server;
                const urlIdx = serverObj.url;
                if (typeof serverIdx2 !== 'number' || typeof urlIdx !== 'number') continue;
                
                const serverName = String(resolve(serverIdx2) || '');
                const url = String(resolve(urlIdx) || '');
                
                if (url && url.startsWith('http')) {
                    servers.push({ title: serverName, url, dub: isDub });
                }
            }
        }
    };
    
    extractLang('embeds');
    extractLang('downloads');
    
    return servers;
}

async function getStreams(tmdbId, mediaType, season, episode) {
    console.log(`[AnimeAV1] Resolving TMDB ID: ${tmdbId}, Season: ${season}, Episode: ${episode}`);
    
    const info = await getTmdbTitles(tmdbId, mediaType);
    if (!info.titleEsES && !info.titleEsMX && !info.titleOriginal && !info.titleEn) {
        console.log("[AnimeAV1] Failed to fetch titles from TMDB.");
        return [];
    }

    const baseMatchTitles = [info.titleEsMX, info.titleEsES, info.titleOriginal, info.titleEn].filter(Boolean);
    const enriched = mediaType === "tv"
        ? await enrichAnimeAliases(baseMatchTitles, season, info.year)
        : { aliases: baseMatchTitles, mapped: null };
    const matchTitles = enriched.aliases;
    if (enriched.mapped) {
        console.log(`[AnimeAV1] Anime metadata mapping -> AniList ${enriched.mapped.id}: ${enriched.mapped.aliases.join(" | ")}`);
    }
    let matchedAnime = null;
    let bestScore = -1;

    // For later anime seasons, try metadata-mapped season aliases FIRST.
    // This mirrors robust anime providers: identify the actual season entry before touching episode logic.
    if (mediaType === "tv" && Number(season) > 1 && enriched.mapped) {
        const mappedSearch = await findAnimeBySearch(enriched.mapped.aliases, mediaType, season, enriched.mapped.year || info.year);
        if (mappedSearch.matchedAnime) {
            matchedAnime = mappedSearch.matchedAnime;
            bestScore = mappedSearch.bestScore + 15;
            console.log(`[AnimeAV1] Season ${season} resolved by metadata aliases -> ${matchedAnime.slug}`);
        }
    }

    // Secondary strategy: locate the base franchise and follow AnimeAV1's own sequel cards.
    if (!matchedAnime && mediaType === "tv" && Number(season) > 1) {
        const baseSearch = await findAnimeBySearch(baseMatchTitles, mediaType, 1, info.year);
        if (baseSearch.matchedAnime) {
            const seasonMedia = await followSeasonChain(baseSearch.matchedAnime, Number(season));
            if (seasonMedia) {
                matchedAnime = seasonMedia;
                bestScore = 120;
                console.log(`[AnimeAV1] Season ${season} resolved by sequel chain -> ${matchedAnime.slug}`);
            }
        }
    }

    // Final fallback: fuzzy search using all known aliases.
    if (!matchedAnime) {
        const fallback = await findAnimeBySearch(matchTitles, mediaType, season, enriched.mapped?.year || info.year);
        matchedAnime = fallback.matchedAnime;
        bestScore = fallback.bestScore;
    }

    if (!matchedAnime) {
        console.log("[AnimeAV1] No matching anime found on site.");
        return [];
    }

    console.log(`[AnimeAV1] Matched Anime: "${matchedAnime.title}" (Score: ${bestScore}) -> ${matchedAnime.slug}`);

    const epNum = mediaType === "movie" ? 1 : episode;
    const epPath = `${matchedAnime.slug}/${epNum}`;
    const dataUrl = `${BASE_URL}/media/${epPath}/__data.json`;
    
    console.log(`[AnimeAV1] Fetching SvelteKit data: ${dataUrl}`);
    let servers = [];
    try {
        const res = await fetch(dataUrl, { headers: { ...HEADERS, "Accept": "application/json" } });
        if (res.ok) {
            const json = await res.json();
            // SvelteKit __data.json: { type: "data", nodes: [null, {...}, {data: [...]}] }
            const dataNode = json?.nodes?.[2] || json?.nodes?.find(n => n?.data?.[0]?.embeds || n?.data?.[0]?.downloads);
            if (dataNode?.data) {
                servers = parseDevalueData(dataNode.data);
            }
        }
    } catch (e) {
        console.error(`[AnimeAV1] Error fetching data:`, e.message);
    }

    console.log(`[AnimeAV1] Extracted ${servers.length} server elements from API.`);

    const streams = [];
    for (const s of servers) {
        const serverName = s.title || "Mirror";
        const embedUrl = s.url;
        if (!embedUrl) continue;

        if (embedUrl.includes("mega.nz") || embedUrl.includes("mega.co")) continue;
        try {
            const embedHost = new URL(embedUrl).hostname;
            if (SKIP_HOSTS.some(h => embedHost.includes(h))) {
                console.log(`[AnimeAV1] Skipping unresolvable host: ${embedHost}`);
                continue;
            }
        } catch (_) {}

        console.log(`[AnimeAV1] Resolving server ${serverName}: ${embedUrl}`);
        const resolved = await resolveUrl(serverName, embedUrl);

        if (resolved === "DEAD") {
            console.log(`[AnimeAV1] Stream is dead/deleted: ${embedUrl}`);
            continue;
        }

        if (resolved) {
            streams.push({
                provider: "AnimeAV1",
                title: `${serverName} \xB7 Direct${s.dub ? " \xB7 DUB" : ""}`,
                url: resolved,
                quality: "720p",
                headers: { "Referer": BASE_URL + "/", "User-Agent": UA }
            });
        } else {
            const isEmbedSafe = EMBED_SAFE_PATTERNS.some(h => embedUrl.includes(h));
            if (isEmbedSafe) {
                streams.push({
                    provider: "AnimeAV1",
                    title: `${serverName} (Embed)${s.dub ? " \xB7 DUB" : ""}`,
                    url: embedUrl,
                    quality: "720p",
                    isEmbed: true,
                    headers: { "Referer": BASE_URL + "/", "User-Agent": UA }
                });
            } else {
                console.log(`[AnimeAV1] Dropping non-resolvable embed: ${embedUrl}`);
            }
        }
    }

    console.log(`[AnimeAV1] Resolved ${streams.length} streams.`);
    return streams;
}

module.exports = { getStreams };
