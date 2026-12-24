export const executionCommand = (message: string) =>
  /^(?:(?:please )?(?:execute|run|start) (?:all )?(?:the )?(?:tests|test cases)|(?:execut[aă]|ruleaz[aă]|porne[sș]te) (?:toate )?(?:testele|cazurile de test)|\/run)[.!]?$/i.test(
    message.trim().replace(/\s+/g, " "),
  );
