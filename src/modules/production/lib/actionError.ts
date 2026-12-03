/** The error of a failed action result, or undefined when it succeeded (with or without data). */
export function actionErrorOf(result: { success: true } | { success: false; error: string }): string | undefined {
  return result.success ? undefined : result.error;
}
