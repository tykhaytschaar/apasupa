// Az adatréteg hibái; az API ezekből készít HTTP-választ.
export class DbError extends Error {
  /**
   * @param {"conflict"|"not_found"|"forbidden"|"invalid"|"auth"|"rate_limited"|"unavailable"} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
