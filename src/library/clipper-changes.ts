import { TFolder, type TAbstractFile, type Vault } from "obsidian";

/** Obsidian delivers indexed changes for this vault, including nested packages and folder renames. */
export function subscribeLibraryChanges(vault: Vault, refresh: () => boolean): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const schedule = (delay: number) => {
		clearTimeout(timer);
		timer = setTimeout(() => { if (!refresh()) schedule(1000); }, delay);
	};
	const relevant = (path: string) => /\.(?:md|pdf)$|(?:^|\/)translation\.json$/i.test(path);
	const changed = (file: TAbstractFile, previous?: string) => {
		if (file instanceof TFolder || relevant(file.path) || previous && relevant(previous)) schedule(300);
	};
	const refs = [vault.on("create", changed), vault.on("modify", changed), vault.on("delete", changed), vault.on("rename", changed)];
	return () => { clearTimeout(timer); refs.forEach(ref => vault.offref(ref)); };
}
