// Text from outside: headlines, company and coin names, typed notes. The dashboard
// builds its page from strings, so a name with a tag in it would become part of the
// page. These look-alikes read the same and do nothing.
export const plain = (text) => String(text ?? "").replace(/</g, "‹").replace(/>/g, "›");
