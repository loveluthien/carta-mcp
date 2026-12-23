// Searches the list of store functions and properties, so that Claude need not read it.
import {getApiList, getBuildApiList} from "./api-list.mjs";

export function searchApi(query, version, build, limit = 20) {
    const {lines, note} = build ? getBuildApiList(build) : getApiList(version);
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found = lines.filter(line => words.every(word => line.toLowerCase().includes(word)));
    // The app and image stores answer most questions, so show them first.
    const rank = line => (line.startsWith("AppStore:") ? 0 : line.startsWith("FrameStore:") ? 1 : 2);
    found.sort((a, b) => rank(a) - rank(b));
    const shown = found.slice(0, limit).map(line => (line.length > 240 ? `${line.slice(0, 240)}…` : line));
    if (!shown.length) return `${note}No match. Try one shorter word.`;
    return note + shown.join("\n") + (found.length > limit ? `\n(${found.length - limit} more; add a word)` : "");
}
