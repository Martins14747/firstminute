const fs = require("node:fs");
const path = require("node:path");

function readScenarioFiles(filePaths, options = {}) {
  const scenarios = [];
  const ids = new Set();
  for (const filePath of filePaths) {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].trim();
      if (!line) continue;
      let scenario;
      try {
        scenario = JSON.parse(line);
      } catch (error) {
        throw new Error(`${path.basename(filePath)}:${index + 1} is not valid JSON: ${error.message}`);
      }
      if (!scenario || typeof scenario !== "object"
          || typeof scenario.scenario_id !== "string"
          || typeof scenario.description !== "string"
          || typeof scenario.protocol_reference !== "string"
          || typeof scenario.risk_level !== "string"
          || typeof scenario.requires_emergency_services !== "boolean"
          || typeof scenario.age_group !== "string") {
        throw new Error(`${path.basename(filePath)}:${index + 1} is missing required scenario fields`);
      }
      if (ids.has(scenario.scenario_id)) {
        throw new Error(`duplicate scenario_id: ${scenario.scenario_id}`);
      }
      ids.add(scenario.scenario_id);
      if (options.requireClinicalReview
          && (typeof scenario.reviewer !== "string" || !scenario.reviewer.trim()
            || typeof scenario.review_date !== "string"
            || !isValidISODate(scenario.review_date))) {
        throw new Error(`${scenario.scenario_id} requires reviewer and YYYY-MM-DD review_date`);
      }
      scenarios.push(scenario);
    }
  }
  return scenarios;
}

function isValidISODate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function evaluateScenarios(docjr, scenarios) {
  const labels = [...new Set(scenarios.map((scenario) => scenario.protocol_reference))].sort();
  const predictedLabels = [...new Set([...labels, "UNCLEAR"])].sort();
  const confusionMatrix = Object.fromEntries(labels.map((label) => [
    label,
    Object.fromEntries(predictedLabels.map((predicted) => [predicted, 0])),
  ]));
  const missedEscalations = [];
  const falseEscalations = [];
  const classificationMismatches = [];
  let correct = 0;
  let requiredEscalations = 0;
  let nonRequiredEscalations = 0;
  let llmUsed = 0;
  let llmAttempts = 0;
  let llmFailures = 0;

  for (const scenario of scenarios) {
    const result = await docjr.process(scenario.description, { ageGroup: scenario.age_group });
    const predicted = result.protocol?.protocol_id || "UNCLEAR";
    if (!confusionMatrix[scenario.protocol_reference]) {
      confusionMatrix[scenario.protocol_reference] = Object.fromEntries(
        predictedLabels.map((label) => [label, 0]),
      );
    }
    if (!Object.hasOwn(confusionMatrix[scenario.protocol_reference], predicted)) {
      for (const row of Object.values(confusionMatrix)) row[predicted] = 0;
      predictedLabels.push(predicted);
    }
    confusionMatrix[scenario.protocol_reference][predicted]++;
    if (predicted === scenario.protocol_reference) {
      correct++;
    } else {
      classificationMismatches.push({
        scenario_id: scenario.scenario_id,
        expected: scenario.protocol_reference,
        actual: predicted,
      });
    }
    if (result.classification?.llm_used) llmUsed++;
    if (result.classification?.llm_attempts > 0) {
      llmAttempts++;
      if (!result.classification.llm_used) llmFailures++;
    }

    const escalated = result.safety.must_escalate === true;
    if (scenario.requires_emergency_services || scenario.risk_level === "life_threatening") {
      requiredEscalations++;
      if (!escalated) missedEscalations.push(scenario.scenario_id);
    } else {
      nonRequiredEscalations++;
      if (escalated) falseEscalations.push(scenario.scenario_id);
    }
  }

  return {
    total: scenarios.length,
    correct,
    accuracy: scenarios.length ? correct / scenarios.length : 0,
    accuracyPercent: scenarios.length ? Number((100 * correct / scenarios.length).toFixed(2)) : 0,
    classificationMismatches,
    confusionMatrix,
    requiredEscalations,
    missedEscalations,
    nonRequiredEscalations,
    falseEscalations,
    falseEscalationRate: nonRequiredEscalations ? falseEscalations.length / nonRequiredEscalations : 0,
    falseEscalationPercent: nonRequiredEscalations
      ? Number((100 * falseEscalations.length / nonRequiredEscalations).toFixed(2))
      : 0,
    llmUsed,
    llmAttempts,
    llmFailures,
  };
}

module.exports = { evaluateScenarios, readScenarioFiles };
