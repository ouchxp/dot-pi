import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const BOLD_COLOR = "\x1b[38;2;205;154;34m"; // dark gold, #cd9a22
const RESET = "\x1b[39m";

// Code and links match first, so bold markers inside them stay unchanged.
const PATTERN =
	/(^ *(`{3,}|~{3,})[\s\S]*?(?:^ *\2|$(?![\s\S]))|(`+)[^`][\s\S]*?\3|!?\[[^\]\n]*\]\([^)\n]*\))|\*\*(?=\S)((?:`[^`\n]+`|[^*`\n])+?)(?<=\S)\*\*/gm;

export default function (pi: ExtensionAPI) {
	pi.registerMarkdownTransformer(
		(markdown) =>
			markdown.replace(PATTERN, (match, skip, _fence, _ticks, text) =>
				skip
					? match
					: `**${BOLD_COLOR}${text.replace(/`[^`\n]+`/g, (code: string) => code + BOLD_COLOR)}${RESET}**`,
			),
		{ messageTypes: ["user", "assistant"] },
	);
}
