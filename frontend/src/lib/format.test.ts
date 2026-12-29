import { describe, expect, it } from "vitest";
import { formatDuration, requireText } from "./format";

describe("textes envoyés au contrat", () => {
  it("compte les octets comme le contrat, pas les caractères", () => {
    expect(requireText("Nom", "a".repeat(64), 64)).toHaveLength(64);
    expect(requireText("Nom", "é".repeat(32), 64)).toHaveLength(32);
    expect(() => requireText("Nom", "é".repeat(33), 64)).toThrow("66 octets sur 64");
  });

  it("refuse un texte vide ou fait d'espaces", () => {
    expect(() => requireText("Nom", "   ", 64)).toThrow("vide");
  });
});

describe("durées affichées", () => {
  it("passe des minutes aux heures puis aux jours", () => {
    expect(formatDuration(462)).toBe("7:42");
    expect(formatDuration(3600)).toBe("1 h 00");
    expect(formatDuration(90 * 86_400)).toBe("90 jours");
  });
});
