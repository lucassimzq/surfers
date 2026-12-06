/** A pull request description, as an agent passes it to open_pr, merge, open_task_pr or merge_task. */
export const PR_DESC = {
  problem: 'The login button did nothing on Safari, so people could not sign in there.',
  solution: 'The button now submits the form itself instead of waiting for a click handler Safari never fires.',
  examples: ['Open the login page in Safari and press Log in → you are signed in.', 'Press Enter in the password box → it signs you in too.'],
};
