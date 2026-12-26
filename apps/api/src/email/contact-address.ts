/** Exact addresses only; additional emails are newline/comma separated in card fields. */
export function contactEmailMatchSql(addressSql: string): string {
  return `(lower(btrim(r.data->>'email'))=lower(btrim(${addressSql})) OR ${additionalContactEmailMatchSql(addressSql)})`;
}

export function additionalContactEmailMatchSql(addressSql: string): string {
  return `(r.data ? 'emails' AND EXISTS (
    SELECT 1 FROM regexp_split_to_table(coalesce(r.data->>'emails',''), E'[,;\\n]+') extra_email(email)
    WHERE btrim(extra_email.email)<>'' AND lower(btrim(extra_email.email))=lower(btrim(${addressSql}))
  ))`;
}
