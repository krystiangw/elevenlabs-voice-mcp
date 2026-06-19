#!/usr/bin/env node
/**
 * elevenlabs-voice-mcp
 *
 * A small Model Context Protocol (MCP) server that gives Claude a voice through
 * the ElevenLabs text-to-speech API. Expose two tools — `list_voices` and
 * `text_to_speech` — over stdio so an MCP client (Claude Code, Claude Desktop)
 * can speak its responses out loud or discover available voices in plain English.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir, platform } from "node:os";
import { join } from "node:path";

const API_BASE = "https://api.elevenlabs.io/v1";
const API_KEY = process.env.ELEVENLABS_API_KEY;

// A sensible default prebuilt voice ("Rachel") and a multilingual model so that
// Polish text reads correctly too. Both are overridable per call.
const DEFAULT_VOICE_ID = process.env.ELEVENLABS_VOICE_ID ?? "21m00Tcm4TlvDq8ikWAM";
const DEFAULT_MODEL_ID = process.env.ELEVENLABS_MODEL_ID ?? "eleven_multilingual_v2";

if (!API_KEY) {
  console.error(
    "Missing ELEVENLABS_API_KEY. Set it in the environment before starting the server."
  );
  process.exit(1);
}

/** Play an audio file through the OS default player (best-effort, macOS/Linux/Windows). */
function play(path: string): void {
  const cmd =
    platform() === "darwin" ? "afplay" : platform() === "win32" ? "powershell" : "aplay";
  const args =
    platform() === "win32"
      ? ["-c", `(New-Object Media.SoundPlayer '${path}').PlaySync()`]
      : [path];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // Playback is a nicety, not a requirement — ignore if no player is available.
  }
}

const server = new McpServer({ name: "elevenlabs-voice", version: "0.1.0" });

server.tool(
  "list_voices",
  "List the ElevenLabs voices available on the configured account (id + name + labels).",
  {},
  async () => {
    const res = await fetch(`${API_BASE}/voices`, {
      headers: { "xi-api-key": API_KEY! },
    });
    if (!res.ok) {
      return {
        isError: true,
        content: [{ type: "text", text: `ElevenLabs /voices failed: ${res.status} ${await res.text()}` }],
      };
    }
    const data = (await res.json()) as { voices: Array<{ voice_id: string; name: string; labels?: Record<string, string> }> };
    const lines = data.voices.map(
      (v) => `${v.name} — ${v.voice_id}${v.labels ? ` (${Object.values(v.labels).join(", ")})` : ""}`
    );
    return { content: [{ type: "text", text: lines.join("\n") || "No voices found." }] };
  }
);

server.tool(
  "text_to_speech",
  "Convert text to speech with ElevenLabs, save it as an MP3, and (optionally) play it.",
  {
    text: z.string().min(1).describe("The text to speak."),
    voice_id: z.string().optional().describe("ElevenLabs voice id. Defaults to the configured voice."),
    model_id: z.string().optional().describe("Model id, e.g. eleven_multilingual_v2 or eleven_turbo_v2_5."),
    output_path: z.string().optional().describe("Where to write the MP3. Defaults to the OS temp dir."),
    play: z.boolean().optional().describe("Play the audio after generating it. Defaults to true."),
  },
  async ({ text, voice_id, model_id, output_path, play: shouldPlay }) => {
    const voice = voice_id ?? DEFAULT_VOICE_ID;
    const res = await fetch(`${API_BASE}/text-to-speech/${voice}`, {
      method: "POST",
      headers: {
        "xi-api-key": API_KEY!,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: model_id ?? DEFAULT_MODEL_ID,
        voice_settings: { stability: 0.5, similarity_boost: 0.75 },
      }),
    });

    if (!res.ok) {
      return {
        isError: true,
        content: [{ type: "text", text: `ElevenLabs text-to-speech failed: ${res.status} ${await res.text()}` }],
      };
    }

    const audio = Buffer.from(await res.arrayBuffer());
    const path = output_path ?? join(tmpdir(), `elevenlabs-${process.pid}-${audio.length}.mp3`);
    await writeFile(path, audio);
    if (shouldPlay !== false) play(path);

    return {
      content: [
        { type: "text", text: `Spoke ${text.length} characters with voice ${voice}. Saved to ${path}.` },
      ],
    };
  }
);

await server.connect(new StdioServerTransport());
console.error("elevenlabs-voice MCP server running on stdio.");
