// 질문 + 답변 기록 + 채점 결과 -> 판정 하나, 그리고 판정들에서 구하는 비율.

export function needsJudge(question, record) {
  return question.expect === "answer" && record.status === "answered";
}

export function verdictOf(question, record, judgment) {
  if (record.status === "infra") return "infra";
  if (record.status === "failed") return "failed";
  if (question.expect === "absent") {
    return record.status === "declined" ? "absent_correct" : "fabricated";
  }
  if (record.status === "declined") return "declined";
  if (!judgment) return "unjudged";
  if (judgment.contradicts) return "wrong";
  if (judgment.points.every(Boolean)) return "correct";
  return "incomplete";
}

export function rates(items) {
  const count = (pred) => items.filter(pred).length;
  const isAnswer = (i) => i.question.expect === "answer";
  const isAbsent = (i) => i.question.expect === "absent";
  const notInfra = (i) => i.verdict !== "infra";
  const answerItems = items.filter((i) => isAnswer(i) && notInfra(i));
  const absentItems = items.filter((i) => isAbsent(i) && notInfra(i));
  const inAccuracy = ["correct", "incomplete", "wrong", "fabricated"];
  const answeredSet = ["correct", "incomplete", "wrong", "unjudged"];
  const verdictIs = (v) => count((i) => i.verdict === v);
  return {
    accuracy: {
      k: verdictIs("correct"),
      n: count((i) => inAccuracy.includes(i.verdict)),
    },
    incomplete: verdictIs("incomplete"),
    answered: {
      k: answerItems.filter((i) => answeredSet.includes(i.verdict)).length,
      n: answerItems.length,
    },
    absentCorrect: {
      k: absentItems.filter((i) => i.verdict === "absent_correct").length,
      n: absentItems.length,
    },
    failed: verdictIs("failed"),
    infra: verdictIs("infra"),
    unjudged: verdictIs("unjudged"),
  };
}
