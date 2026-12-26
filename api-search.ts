// Searches the recipes, and the list of store functions and properties, so that the AI need not read them.
import {type Commit, getApiList, getBuildApiList} from "./api-list.ts";
import {findRecipe} from "./recipes.ts";

/** Finds the lines for one topic. When no line has all the words, it gives those with the most. */
function findLines(lines: string[], topic: string, limit: number): string {
    const words = topic.toLowerCase().split(/\s+/).filter(Boolean);
    const scored = lines.map(line => ({line, score: words.filter(word => line.toLowerCase().includes(word)).length}));
    const best = Math.max(0, ...scored.map(({score}) => score));
    if (!best) return `No match for "${topic}". Try one shorter word.`;
    const found = scored.filter(({score}) => score === best).map(({line}) => line);
    // The app and image stores answer most questions, so show them first.
    const rank = (line: string) => (line.startsWith("AppStore:") ? 0 : line.startsWith("FrameStore:") ? 1 : 2);
    found.sort((a, b) => rank(a) - rank(b));
    const shown = found.slice(0, limit).map(line => (line.length > 240 ? `${line.slice(0, 240)}…` : line));
    const partial = best < words.length ? `No line has all of "${topic}". Closest:\n` : "";
    return partial + shown.join("\n") + (found.length > limit ? `\n(${found.length - limit} more; add a word)` : "");
}

/** Searches for one or more topics, separated by commas. They share the limit of lines. A recipe comes first, with fewer lines. */
export function searchApi(query: string, version?: string, build?: Commit, limit = 20): string {
    const {lines, note} = build ? getBuildApiList(build) : getApiList(version);
    const topics = query.split(",").map(topic => topic.trim()).filter(Boolean).slice(0, 5);
    if (!topics.length) return "Give at least one word.";
    const each = Math.ceil(limit / topics.length);
    const shown = new Set<string>();
    const parts = topics.map(topic => {
        const recipe = findRecipe(topic);
        if (!recipe) return findLines(lines, topic, each);
        if (shown.has(recipe.title)) return "";
        shown.add(recipe.title);
        return `Tested example, ${recipe.title}. Change its values:\n${recipe.code}\nMore:\n${findLines(lines, topic, Math.min(each, 5))}`;
    });
    return note + parts.filter(Boolean).join("\n\n");
}
