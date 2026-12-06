// The three spots on Home (spec 50): books, classes and courses, and everything else (contacts, chat
// history, other notes). A set's spot is its type, which Sort sets and the set's page can change.
import type { Project, ProjectType } from "./types";

export type Spot = { type: ProjectType; title: string; empty: string };

export const SPOTS: Spot[] = [
  { type: "book", title: "Books", empty: "Books you add are kept here." },
  { type: "class", title: "Classes and courses", empty: "Class notes, slides and course material are kept here." },
  { type: "other", title: "Other", empty: "Contacts, chat history and other notes are kept here." },
];

/** A set without a type is a book, as everywhere else (spec 3); a type this version does not know is other. */
export const spotOf = (p: Pick<Project, "type">): ProjectType => (p.type === undefined || p.type === "book" ? "book" : p.type === "class" ? "class" : "other");

/** Every spot, in order, with its sets in the order given. Empty spots are kept: each has its place. */
export function bySpot<T extends Pick<Project, "type">>(projects: T[]): (Spot & { projects: T[] })[] {
  return SPOTS.map((s) => ({ ...s, projects: projects.filter((p) => spotOf(p) === s.type) }));
}
