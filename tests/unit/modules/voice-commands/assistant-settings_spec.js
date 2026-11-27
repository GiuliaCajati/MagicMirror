import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import Settings from "../../../../modules/voice-commands/assistant-settings";

const { listLocalModels, ollamaAddress, readAssistantSettings, saveAssistantSettings, settingsPath } = Settings;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("Ollama assistant setup", () => {
	it("accepts an IP, hostname, or explicit base URL", () => {
		expect(ollamaAddress("192.168.1.15")).toBe("http://192.168.1.15:11434");
		expect(ollamaAddress("dylan-pc.local:9876")).toBe("http://dylan-pc.local:9876");
		expect(ollamaAddress("dylan-pc.local:80")).toBe("http://dylan-pc.local");
		expect(ollamaAddress("::1")).toBe("http://[::1]:11434");
		expect(ollamaAddress("https://dylan-pc.local")).toBe("https://dylan-pc.local");
		expect(() => ollamaAddress("http://user:pass@dylan-pc.local")).toThrow();
	});

	it("checks /api/tags and lists only downloaded local models", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: () => Promise.resolve({ models: [
				{ name: "gemma:latest", size: 2000 },
				{ model: "qwen:1.5b", size: 1000 },
				{ name: "gemma:latest", size: 2000 },
				{ name: "model-cloud:latest", size: 50 },
				{ name: "remote-model", size: 50, remote_host: "https://ollama.com" },
				{ name: "empty", size: 0 }
			] })
		});
		vi.stubGlobal("fetch", fetchMock);
		expect(await listLocalModels("http://dylan-pc.local:11434")).toEqual(["gemma:latest", "qwen:1.5b"]);
		expect(fetchMock.mock.calls[0][0].href).toBe("http://dylan-pc.local:11434/api/tags");
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
	});

	it("writes a private settings file and preserves the selection when disabled", async () => {
		const home = await mkdtemp(join(tmpdir(), "mm-assistant-settings-"));
		try {
			const file = settingsPath(home);
			const chosen = { enabled: true, url: "http://dylan-pc.local:11434", model: "gemma:latest" };
			expect(file).toBe(join(home, ".config", "magicmirror", "assistant.json"));
			expect(readAssistantSettings(file)).toBeNull();
			await saveAssistantSettings(chosen, file);
			expect(readAssistantSettings(file)).toEqual(chosen);
			expect((await stat(file)).mode & 0o777).toBe(0o600);
			const disabled = { ...chosen, enabled: false };
			await saveAssistantSettings(disabled, file);
			expect(readAssistantSettings(file)).toEqual(disabled);
		} finally {
			await rm(home, { recursive: true, force: true });
		}
	});
});
