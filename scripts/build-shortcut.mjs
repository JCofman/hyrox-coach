#!/usr/bin/env node
/**
 * Builds the "Hyrox Coach Sync" iPhone shortcut (docs/iphone-shortcut.md) as a .shortcut file.
 *
 *   node scripts/build-shortcut.mjs            -> shortcuts/*.shortcut (unsigned)
 *   shortcuts sign -m anyone -i <in> -o <out>  -> signed file the iPhone can import (needs a Mac
 *                                                 signed in to iCloud)
 *
 * Apple does not document this file format. The Health parts (sample type labels, the
 * "Start Date is in the last 30 days" filter, the Repeat Item properties) follow community
 * reverse-engineering and have not been confirmed on a phone yet. Two variants are written: with
 * and without the Workouts block, in case the phone rejects that block.
 */
import { randomUUID } from "crypto";
import { execFileSync } from "child_process";
import { mkdirSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "shortcuts");
const PLACEHOLDER = "￼";
const uuid = () => randomUUID().toUpperCase();

// ---------------------------------------------------------------------------
// Tiny XML plist writer
// ---------------------------------------------------------------------------

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function plist(value, indent = "") {
  const next = indent + "  ";
  if (value === true) return `${indent}<true/>`;
  if (value === false) return `${indent}<false/>`;
  if (typeof value === "number")
    return Number.isInteger(value)
      ? `${indent}<integer>${value}</integer>`
      : `${indent}<real>${value}</real>`;
  if (typeof value === "string") return `${indent}<string>${esc(value)}</string>`;
  if (Array.isArray(value)) {
    if (!value.length) return `${indent}<array/>`;
    return `${indent}<array>\n${value.map((v) => plist(v, next)).join("\n")}\n${indent}</array>`;
  }
  const entries = Object.entries(value);
  if (!entries.length) return `${indent}<dict/>`;
  return `${indent}<dict>\n${entries
    .map(([k, v]) => `${next}<key>${esc(k)}</key>\n${plist(v, next)}`)
    .join("\n")}\n${indent}</dict>`;
}

// ---------------------------------------------------------------------------
// Shortcut building blocks
// ---------------------------------------------------------------------------

const action = (id, params) => ({
  WFWorkflowActionIdentifier: `is.workflow.actions.${id}`,
  WFWorkflowActionParameters: params,
});

const actionOutput = (outputUUID, outputName) => ({
  Value: { Type: "ActionOutput", OutputUUID: outputUUID, OutputName: outputName },
  WFSerializationType: "WFTextTokenAttachment",
});

const namedVariable = (name) => ({
  Value: { Type: "Variable", VariableName: name },
  WFSerializationType: "WFTextTokenAttachment",
});

/** A Repeat Item property, optionally formatted as an ISO 8601 date with time */
function repeatItem(property, isoDate = false) {
  const aggrandizements = [{ Type: "WFPropertyVariableAggrandizement", PropertyName: property }];
  if (isoDate) {
    aggrandizements.push({
      Type: "WFDateFormatVariableAggrandizement",
      WFDateFormatStyle: "ISO 8601",
      WFISO8601IncludeTime: true,
    });
  }
  return { Type: "Variable", VariableName: "Repeat Item", Aggrandizements: aggrandizements };
}

/**
 * Text with variables: parts are plain strings or variable references. Shortcuts stores the
 * text with U+FFFC where each variable sits, keyed by its UTF-16 position.
 */
function tokenString(parts) {
  let string = "";
  const attachmentsByRange = {};
  for (const part of parts) {
    if (typeof part === "string") {
      string += part;
    } else {
      attachmentsByRange[`{${string.length}, 1}`] = part;
      string += PLACEHOLDER;
    }
  }
  return { Value: { string, attachmentsByRange }, WFSerializationType: "WFTextTokenString" };
}

function textAction(content) {
  const id = uuid();
  const text = typeof content === "string" ? content : tokenString(content);
  return { id, action: action("gettext", { UUID: id, WFTextActionText: text }) };
}

const appendToLines = (textId) =>
  action("appendvariable", { WFVariableName: "Lines", WFInput: actionOutput(textId, "Text") });

/** Find Health Samples of one type whose start date is in the last 30 days */
function findHealthSamples(typeLabel) {
  const id = uuid();
  return {
    id,
    action: action("filter.health.quantity", {
      UUID: id,
      WFContentItemFilter: {
        Value: {
          WFActionParameterFilterPrefix: 1,
          WFContentPredicateBoundedDate: false,
          WFActionParameterFilterTemplates: [
            {
              Bounded: true,
              Operator: 4,
              Property: "Type",
              Removable: false,
              Values: {
                Enumeration: {
                  Value: typeLabel,
                  WFSerializationType: "WFStringSubstitutableState",
                },
              },
            },
            {
              Operator: 1001, // is in the last
              Property: "Start Date",
              Removable: true,
              Values: { Number: "30", Unit: 16 }, // 16 = days
            },
          ],
        },
        WFSerializationType: "WFContentPredicateTableTemplate",
      },
    }),
  };
}

/** Find samples, then for each one write a line built from `lineParts` and add it to Lines */
function sampleBlock(typeLabel, lineParts) {
  const find = findHealthSamples(typeLabel);
  const group = uuid();
  const line = textAction(lineParts);
  return [
    find.action,
    action("repeat.each", {
      GroupingIdentifier: group,
      WFControlFlowMode: 0,
      WFInput: actionOutput(find.id, "Health Samples"),
    }),
    line.action,
    appendToLines(line.id),
    action("repeat.each", { GroupingIdentifier: group, WFControlFlowMode: 2, UUID: uuid() }),
  ];
}

// ---------------------------------------------------------------------------
// The shortcut
// ---------------------------------------------------------------------------

const workoutBlock = sampleBlock("Workouts", [
  "workout; start=",
  repeatItem("Start Date", true),
  "; end=",
  repeatItem("End Date", true),
  "; type=",
  repeatItem("Type"),
  "; name=",
  repeatItem("Name"),
  "; duration=",
  repeatItem("Duration"),
]);

// Type labels as the Find Health Samples picker shows them in English; the line text is what
// hyrox-coach reads and stays fixed.
const METRICS = [
  ["Resting Heart Rate", "Resting Heart Rate"],
  ["Heart Rate Variability", "Heart Rate Variability"],
  ["VO2 Max", "VO2 Max"],
  ["Weight", "Weight"],
];

const metricBlocks = METRICS.flatMap(([label, name]) =>
  sampleBlock(label, [
    `metric; type=${name}; date=`,
    repeatItem("Start Date", true),
    "; value=",
    repeatItem("Value"),
  ])
);

function buildShortcut(withWorkouts) {
  const header = textAction("hyrox-coach export v1");
  const combineId = uuid();
  const actions = [
    header.action,
    appendToLines(header.id),
    ...(withWorkouts ? workoutBlock : []),
    ...metricBlocks,
    action("text.combine", {
      UUID: combineId,
      WFTextSeparator: "New Lines",
      text: namedVariable("Lines"),
    }),
    action("documentpicker.save", {
      WFInput: actionOutput(combineId, "Combined Text"),
      WFAskWhereToSave: false,
      WFFileDestinationPath: "HyroxCoach/hyrox-coach-export.txt",
      WFSaveFileOverwrite: true,
    }),
  ];

  return {
    WFWorkflowClientVersion: "2605.0.5",
    WFWorkflowMinimumClientVersion: 900,
    WFWorkflowMinimumClientVersionString: "900",
    WFWorkflowIcon: { WFWorkflowIconStartColor: 4282601983, WFWorkflowIconGlyphNumber: 59511 },
    WFWorkflowImportQuestions: [],
    WFWorkflowTypes: [],
    WFWorkflowInputContentItemClasses: [],
    WFWorkflowHasShortcutInputVariables: false,
    WFWorkflowActions: actions,
  };
}

mkdirSync(OUT_DIR, { recursive: true });
for (const [file, withWorkouts] of [
  ["Hyrox Coach Sync", true],
  ["Hyrox Coach Sync ohne Workouts", false],
]) {
  const xmlPath = join(OUT_DIR, `${file}.plist`);
  const outPath = join(OUT_DIR, `${file}.shortcut`);
  writeFileSync(
    xmlPath,
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${plist(buildShortcut(withWorkouts))}\n</plist>\n`
  );
  execFileSync("plutil", ["-convert", "binary1", "-o", outPath, xmlPath]);
  unlinkSync(xmlPath);
  console.log(`Wrote ${outPath} (unsigned)`);
}
