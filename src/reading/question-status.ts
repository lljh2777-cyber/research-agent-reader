import type { ProviderProfile } from "../providers/profile";
import { structuredProfileKey } from "../providers/structured";

export function readingRecipient(profile?: ProviderProfile) {
	if (!profile) return;
	return { id: profile.id, label: profile.name + " · " + profile.model, key: JSON.stringify([profile.id, structuredProfileKey(profile), profile.webSearch]) };
}

/** Describe the next request using the same choices as the sender. */
export function questionStatus(model: string | undefined, scope: string, web: boolean | string): string {
	const network = typeof web === "string" ? web : web ? "联网开启" : "联网关闭";
	return [model?.trim() || "未选择模型", scope, network].join(" · ");
}
