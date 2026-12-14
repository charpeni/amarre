import {
  Plugin,
  PluginSettingTab,
  Setting,
  Notice,
  requestUrl,
  parseYaml,
  stringifyYaml,
  type App,
  type TFile,
} from "obsidian";
import {
  entriesDirectory,
  fieldsForSync,
  topicsDirectory,
  topicPath,
  readNote,
  renderNote,
  safeName,
  sameFields,
  type Entry,
  type LinkedNote,
} from "./notes";

const CONNECTION = "amarre-sync.connection";

interface Connection {
  origin: string;
  token: string;
}

interface Resolution {
  file: TFile;
  mode: "vault" | "server";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class AmarreSync extends Plugin {
  connection?: Connection;
  status = "";
  statusEl?: HTMLElement;
  private running = false;
  private stopped = false;
  private lastIssues = "";

  async onload() {
    this.connection = this.app.loadLocalStorage(CONNECTION);
    this.status = this.connection
      ? "Waiting for the vault to open."
      : "Pair this vault with your Amarre server.";
    this.addSettingTab(new SyncSettings(this.app, this));
    this.addCommand({ id: "sync", name: "Sync now", callback: () => this.sync(true) });
    for (const [mode, label] of [
      ["vault", "Keep this note’s Obsidian version"],
      ["server", "Keep this note’s Amarre version"],
    ] as const) {
      this.addCommand({
        id: "resolve-" + mode,
        name: label,
        checkCallback: (checking) => {
          const file = this.app.workspace.getActiveFile();
          if (!file || !file.path.startsWith(entriesDirectory + "/") || file.extension !== "md")
            return false;
          if (!checking) this.sync(true, { file, mode });
          return true;
        },
      });
    }
    this.addCommand({
      id: "capture",
      name: "Capture a selected Instagram or X link",
      editorCallback: async (editor) => {
        try {
          const url = editor.getSelection() || editor.getLine(editor.getCursor().line);
          const result = await this.api<{ message: string }>("/api/collect", { url });
          new Notice(result.message);
        } catch (error) {
          new Notice(errorMessage(error));
        }
      },
    });
    this.app.workspace.onLayoutReady(() => {
      if (this.stopped) return;
      this.sync(false);
      this.registerInterval(window.setInterval(() => this.sync(false), 60000));
    });
  }

  onunload() {
    this.stopped = true;
  }

  private async request<T>(
    origin: string,
    path: string,
    data?: object,
    token?: string,
  ): Promise<T> {
    const response = await requestUrl({
      url: origin + path,
      method: data ? "POST" : "GET",
      headers: token ? { Authorization: "Bearer " + token } : {},
      ...(data ? { contentType: "application/json", body: JSON.stringify(data) } : {}),
      throw: false,
    });
    if (response.status >= 400) {
      let message;
      try {
        message = response.json.error;
      } catch {
        /* Server may be behind a proxy. */
      }
      throw Error(message || "Amarre returned HTTP " + response.status + ".");
    }
    return response.json;
  }

  private api<T>(path: string, data?: object): Promise<T> {
    if (!this.connection) throw Error("Pair this vault in Amarre Sync settings.");
    return this.request<T>(this.connection.origin, path, data, this.connection.token);
  }

  async pair(address: string, code: string) {
    if (this.running) throw Error("Wait for the current sync to finish.");
    const url = new URL(address);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw Error("Enter the HTTP or HTTPS address of your own Amarre server.");
    }
    const result = await this.request<{ token: string }>(url.origin, "/api/pair", {
      code: code.trim().toLowerCase(),
      device: ("Obsidian · " + this.app.vault.getName()).slice(0, 120),
    });
    if (typeof result.token !== "string" || !result.token)
      throw Error("The server did not return a device token.");
    this.connection = { origin: url.origin, token: result.token };
    this.app.saveLocalStorage(CONNECTION, this.connection);
    await this.sync(true);
  }

  private async folders(path: string) {
    const vault = this.app.vault;
    let parent = "";
    for (const name of path.split("/")) {
      parent = parent ? parent + "/" + name : name;
      if (!vault.getAbstractFileByPath(parent)) await vault.createFolder(parent);
    }
  }

  private async topicFiles(topics: string[]) {
    const vault = this.app.vault;
    for (const topic of topics) {
      const path = topicPath(topic) + ".md";
      if (!vault.getAbstractFileByPath(path) && !(await vault.adapter.exists(path))) {
        await vault.create(path, "# " + topic + "\n");
      }
    }
  }

  async sync(notify: boolean, resolution?: Resolution) {
    if (this.running || this.stopped || !this.connection) {
      if (notify)
        new Notice(
          this.running ? "A sync is already running." : "Pair this vault in Amarre Sync settings.",
        );
      return;
    }
    this.running = true;
    const problems: string[] = [];
    let changed = 0;
    try {
      const { entries } = await this.api<{ entries: Entry[] }>("/api/obsidian");
      if (this.stopped) return;
      const vault = this.app.vault;
      await this.folders(entriesDirectory);
      await this.folders(topicsDirectory);
      const linked = new Map<string, { file: TFile; text: string; note: LinkedNote } | null>();
      let incompleteIndex = false;
      for (const file of vault.getMarkdownFiles()) {
        if (!file.path.startsWith(entriesDirectory + "/")) continue;
        try {
          const text = await vault.read(file);
          const note = readNote(text, parseYaml);
          if (!note) {
            // A temporarily incomplete frontmatter block can hide a renamed linked note.
            if (/^---(?:\r?\n|$)/.test(text) && /^(?:amarre_id|amarre_revision):/m.test(text)) {
              incompleteIndex = true;
              problems.push(file.path + ": incomplete Amarre properties.");
            }
            continue;
          }
          const id = note.properties.amarre_id;
          if (linked.has(id)) {
            linked.set(id, null);
            problems.push(file.path + ": duplicate Amarre ID. Keep one linked copy.");
          } else linked.set(id, { file, text, note });
        } catch (error) {
          incompleteIndex = true;
          problems.push(file.path + ": " + errorMessage(error));
        }
      }
      let resolved = false;
      for (const remote of entries) {
        const local = linked.get(remote.id);
        if (local === null || (resolution && local?.file !== resolution.file)) continue;
        if (this.stopped) return;
        try {
          if (!/^[a-f0-9]{32}$/.test(remote.id)) throw Error("Invalid field guide ID.");
          if (!local) {
            if (incompleteIndex) continue;
            // Keep below the filesystem byte limit even for multibyte titles.
            const title = Array.from(safeName(remote.fields.title)).slice(0, 45).join("");
            const path = entriesDirectory + "/" + title + " - " + remote.id + ".md";
            await vault.create(path, renderNote(remote, stringifyYaml));
            changed++;
          } else {
            const { note, file, text } = local;
            const fields = fieldsForSync(note.fields, remote.fields);
            const revision = note.properties.amarre_revision;
            let merged = remote;
            if (resolution?.mode !== "server" && !sameFields(fields, remote.fields)) {
              merged = await this.api<Entry>("/api/obsidian", {
                id: remote.id,
                fields,
                revision: resolution?.mode === "vault" ? remote.revision : revision,
              });
            }
            if (this.stopped) return;
            if (
              revision !== merged.revision ||
              !sameFields(fields, merged.fields) ||
              note.properties.source !== merged.url
            ) {
              await vault.process(file, (latest) => {
                if (text !== latest) throw Error("Edited during sync. Will retry.");
                return renderNote(merged, stringifyYaml, note);
              });
              changed++;
            }
            await this.topicFiles(merged.fields.topics);
            resolved = true;
            continue;
          }
          await this.topicFiles(remote.fields.topics);
        } catch (error) {
          problems.push((local?.file.path || remote.fields.title) + ": " + errorMessage(error));
        }
      }
      if (resolution && !resolved && !problems.length)
        problems.push("The active note has no matching ready entry.");
      const time = new Date().toLocaleTimeString();
      const issues = problems.join("\n");
      if (!notify && issues && issues !== this.lastIssues)
        new Notice("Amarre Sync needs attention. Open its settings for details.");
      this.lastIssues = issues;
      this.status = issues || "Synced at " + time + " · " + changed + " notes updated.";
    } catch (error) {
      this.status = "Sync could not finish. " + errorMessage(error);
    } finally {
      this.running = false;
    }
    if (notify) new Notice(this.status, 8000);
    if (this.statusEl?.isConnected) this.statusEl.setText(this.status);
  }
}

class SyncSettings extends PluginSettingTab {
  constructor(
    app: App,
    readonly plugin: AmarreSync,
  ) {
    super(app, plugin);
  }

  display() {
    const { containerEl, plugin } = this;
    containerEl.empty();
    let address = plugin.connection?.origin || "",
      code = "";
    new Setting(containerEl)
      .setName("Amarre server")
      .setDesc("Use the address you open on your home network or private VPN.")
      .addText((t) =>
        t
          .setPlaceholder("http://192.168.1.20:8765")
          .setValue(address)
          .onChange((value) => (address = value.trim())),
      );
    new Setting(containerEl)
      .setName("Pairing code")
      .setDesc("On the Amarre host, open pairing_code.")
      .addText((t) => {
        t.inputEl.type = "password";
        t.onChange((value) => (code = value));
      })
      .addButton((b) =>
        b.setButtonText("Pair").onClick(async () => {
          b.setDisabled(true);
          try {
            await plugin.pair(address, code);
            this.display();
          } catch (error) {
            new Notice(errorMessage(error));
          } finally {
            b.setDisabled(false);
          }
        }),
      );
    new Setting(containerEl)
      .setName("Field guide")
      .setDesc(
        "Sync runs every minute while this vault is open. Conflicting fields are listed below.",
      )
      .addButton((b) => b.setButtonText("Sync now").onClick(() => plugin.sync(true)));
    plugin.statusEl = containerEl.createEl("pre", { text: plugin.status });
  }
}
export = AmarreSync;
