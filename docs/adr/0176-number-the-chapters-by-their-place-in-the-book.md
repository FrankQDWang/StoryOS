# Number the Chapters by Their Place in the Book

The number of a Chapter was in the letters of its title. After a move, a delete, or a 楔子, it was not its place, and the assistant counted differently. The author decided that the place gives the number ([#2767](https://github.com/FrankQDWang/StoryOS/issues/2767)).

- The stored title stays as the author typed it. Each reader computes the shown title from the stored titles of the book, in its order: the number, then the name. A typed number at the start is no part of the name.
- A 楔子, a 番外, and the other words of the rule take no number.
- The address of a Chapter in the functions of the assistant is its shown number. A Chapter with no number has an address below 0, and the list tells the model to name it by its title. A number in a message of the author is the shown number.
- The rule has one owner on the Server (`chapter_title.rs`) and one on the page (`chapter-number.ts`). One table of cases tests both.
- The embedding text of a passage has only the name, so a move makes no new vector.

## Considered options

- A column for the number, or new stored titles at each move. Rejected: one move then writes each later Chapter.
- The place in the whole list as the address. Rejected: the model then has two numbers for one Chapter.
