# pi-teen

Version ultra-allégée et headless de **Pi Agent** dédiée à la **génération de reasoning traces vérifiées** et d’exports **SFT** pilotés par un fichier de configuration **YAML**.

---

## Ce qui a été dégagé vs gardé

- **Dégagé (~−93 % du monorepo upstream)** : `apps/{p2,p2-mac,p3}`, `packages/{chord,durable,env,evals,codemode,tui,coding-agent}`, TUI interactive, gestionnaire de paquets, `export-html`, `llama`, `bug-report`, `radius`, `examples/`, tests & scripts de release upstream.
- **Gardé (le cœur en or)** :
  - `packages/ai` — couche LLM complète avec **tous les providers custom** (`openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`, `base_url` / `api_key` / `headers` / `compat` arbitraires).
  - `packages/agent` — boucle agentique pure (`Agent`, tool execution, steering).
  - `packages/mcp` — client **MCP** complet (`stdio` & `StreamableHttp`).
  - `packages/schema` + `packages/telemetry` — validation JSON Schema des outils.
- **Ajouté (`packages/pi-teen`)** :
  - Configuration **YAML** unique (`pi-teen.example.yaml`) avec interpolation `${ENV_VAR}`.
  - Chargeur de **Skills** `.md` (inline ou index) avec **Skill Dropout** programmable à l’export SFT (`Context Distillation`).
  - Intégration **MCP** native déclarée dans le YAML.
  - Outils headless confinés au workspace (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`) avec **sandbox Docker `--network none`** optionnel pour `bash`.
  - Enregistreur automatique dans `output_dir` :
    - `sessions/<task_id>.jsonl` : trace complète (messages, `thinking`, `toolCall`, `toolResult`, usage, verdict).
    - `manifest.jsonl` : résumé & statut (`pass`, `fail`, `unverified`, `loop`, `timeout`, `error`).
    - `sft.jsonl` : export prêt entraînement avec `train_mask` (`0` sur `system`/`user`/`toolResult`, `1` sur `assistant`) et `skill_dropout`.

---

## Build & Utilisation

```bash
npm install
npm run build

# Mode tâche unique
node packages/pi-teen/dist/cli.js --config pi-teen.example.yaml --prompt "Audite src/main.c"

# Mode batch (JSONL ou dossier contenant */task.json)
node packages/pi-teen/dist/cli.js --config pi-teen.example.yaml --tasks ./tasks.jsonl --concurrency 4
```
