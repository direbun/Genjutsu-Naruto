const moduleId = "naruto-gen-jutsu-checker";
const defaults = { enabled: true, criticalFailure: -5, success: 0, criticalSuccess: 5 };

Hooks.once("init", () => {
  if (game.system.id !== "n5eb" || !game.modules.get("midi-qol")?.active) return;
  const api = globalThis.dnd5e;
  if (!api?.documents || api.documents.AppliedRules) return;

  // Midi 14 queries D&D 5e 6's additional effect rules before it queues a
  // save. N5eB 3.1 has no such rules; its own roll modes still apply.
  class EmptyAppliedRules extends Array {
    static collect() { return new EmptyAppliedRules(); }
    filterWith() { return this; }
    toAdvantageCounts() {
      return {
        advantages: { count: 0, suppressed: false },
        disadvantages: { count: 0, suppressed: false },
        override: null
      };
    }
  }
  // N5eB freezes the export table. Preserve its exports and their descriptors.
  const documents = Object.create(Object.getPrototypeOf(api.documents),
    Object.getOwnPropertyDescriptors(api.documents));
  Object.defineProperty(documents, "AppliedRules", { value: EmptyAppliedRules, enumerable: true });
  api.documents = Object.freeze(documents);
});

function isGenjutsu(item) {
  return item?.type === "spell" && item.system.jutsu?.type === "genjutsu";
}

function validThresholds({ criticalFailure, success, criticalSuccess }) {
  return [criticalFailure, success, criticalSuccess].every(Number.isSafeInteger)
    && success - criticalFailure >= 2 && criticalSuccess > success;
}

function itemThresholds(item) {
  const stored = item.getFlag(moduleId, "thresholds");
  if (!stored || !validThresholds(stored)) return defaults;
  // Older versions stored their defaults in full when the checkbox was enabled.
  if (!stored.version && stored.criticalFailure === -10 && stored.success === 0 && stored.criticalSuccess === 10) {
    return { ...defaults, enabled: stored.enabled };
  }
  return stored;
}

function activeThresholds(item) {
  if (!isGenjutsu(item)) return;
  const settings = itemThresholds(item);
  if (settings.enabled) return settings;
}

function outcome(total, dc, settings) {
  if (!Number.isFinite(total) || !Number.isFinite(dc)) return;
  const margin = total - dc;
  if (margin <= settings.criticalFailure) return "Critical Failure";
  if (margin < settings.success) return "Failure";
  if (margin < settings.criticalSuccess) return "Success";
  return "Critical Success";
}

async function configure(item) {
  const settings = itemThresholds(item);
  const field = (key, label) => `<label class="form-group"><span>${label}</span>
    <input type="number" name="${key}" value="${settings[key]}" step="1" required></label>`;
  const result = await foundry.applications.api.DialogV2.prompt({
    window: { title: "Genjutsu save thresholds" },
    rejectClose: false,
    content: `<label><input type="checkbox" name="enabled" ${settings.enabled ? "checked" : ""}>
      Show save outcomes in chat</label>
      <p>Compare the saving throw total to the save DC. Enter offsets from the DC.</p>
      ${field("criticalFailure", "Critical Failure at or below DC plus")}
      <p>Failure covers the totals between Critical Failure and Success.</p>
      ${field("success", "Success starts at DC plus")}
      ${field("criticalSuccess", "Critical Success starts at DC plus")}`,
    ok: {
      label: "Save thresholds",
      callback: (_event, button) => {
        const fields = button.form.elements;
        const values = {
          version: 2,
          enabled: fields.enabled.checked,
          criticalFailure: fields.criticalFailure.valueAsNumber,
          success: fields.success.valueAsNumber,
          criticalSuccess: fields.criticalSuccess.valueAsNumber
        };
        if (!validThresholds(values)) {
          throw new Error("Enter whole-number offsets in ascending order and leave at least one total for Failure.");
        }
        return values;
      }
    }
  });
  if (result) await item.setFlag(moduleId, "thresholds", result);
}

Hooks.on("renderItemSheet5e", (sheet, html) => {
  const item = sheet.document;
  if (!isGenjutsu(item) || !sheet.isEditable) return;
  const details = html.querySelector(".genjutsu-stimuli");
  if (!details || details.parentElement.querySelector("[data-genjutsu-thresholds]")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.genjutsuThresholds = "";
  button.textContent = "Genjutsu save thresholds";
  button.addEventListener("click", () => configure(item).catch(error => ui.notifications.error(error.message)));
  details.before(button);
});

// Midi copies rollTotal into the existing save card after this hook. Keeping the
// degree inside that field preserves its per-target roll visibility rules.
Hooks.on("midi-qol.postCheckSaves", workflow => {
  const settings = activeThresholds(workflow.item);
  if (!settings || !workflow.saveActivity?.save) return;
  for (const row of workflow.saveDisplayData ?? []) {
    if (row.rollTotal == null || String(row.rollTotal).trim() === "") continue;
    const degree = outcome(Number(row.rollTotal), workflow.saveDC, settings);
    if (degree) row.rollTotal = `${row.rollTotal} · ${degree}`;
  }
});

// Snapshot the result on the target's own save message. N5eB and Midi store
// the originating cast in different fields.
Hooks.on("preCreateChatMessage", message => {
  if (message.getFlag("n5eb", "roll.type") !== "save") return;
  const cardId = message.getFlag("n5eb", "originatingMessage") ?? message.system?.origin;
  const degrees = message.rolls.map(roll => {
    const origin = game.messages.get(cardId ?? roll.options.originatingMessage);
    const settings = activeThresholds(origin?.getAssociatedItem?.());
    if (!settings) return null;
    const dc = roll.options.target ?? origin.getAssociatedActivity?.()?.save?.dc?.value;
    return outcome(roll.total, dc, settings) ?? null;
  });
  if (degrees.some(Boolean)) message.updateSource({ [`flags.${moduleId}.degrees`]: degrees });
});

Hooks.on("renderChatMessageHTML", (message, html) => {
  const degrees = message.getFlag(moduleId, "degrees");
  if (!message.isContentVisible || !Array.isArray(degrees)) return;
  html.querySelectorAll(".dice-total").forEach((total, index) => {
    if (degrees[index] && !total.querySelector("[data-genjutsu-degree]")) {
      const label = document.createElement("strong");
      label.dataset.genjutsuDegree = "";
      label.textContent = ` · ${degrees[index]}`;
      total.append(label);
    }
  });
});
