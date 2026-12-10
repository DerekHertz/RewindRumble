/**
 * Every `eslint-disable` directive needs a `-- reason`, so a suppression cannot land as a bare
 * comment. Unused directives are a separate ESLint check (`--report-unused-disable-directives`).
 */
export default {
  meta: {
    type: "problem",
    docs: { description: "eslint-disable directives must include a -- reason" },
    schema: [],
    messages: {
      missing: "Disable directive needs a `-- reason` explaining why this suppression is intentional.",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const body = comment.value.trim();
          if (!/^eslint-disable(?:-next-line|-line)?\b/.test(body)) continue;
          if (/\s--\s+\S/.test(body)) continue;
          context.report({ loc: comment.loc, messageId: "missing" });
        }
      },
    };
  },
};
