/** One Claude model the sign-in of this machine can use. */
export interface ClaudeModel {
  /** What is saved as the model of a role: an alias (`sonnet`) or a model id. */
  readonly value: string;
  readonly name: string;
  /** One line on what it is for; may be empty. */
  readonly about: string;
}

/** The `data` of `GET /api/setup/claude-models`. */
export interface ClaudeModelsData {
  readonly models: readonly ClaudeModel[];
}
