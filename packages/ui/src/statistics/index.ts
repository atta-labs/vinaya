// Statistics' components: the board with its filters, count strip and answer cards, the short list of every question, the opened answer with its
// per-key table and the runs behind a figure, and the states (reading, an empty Log, a source not reached), drawn
// from a picture passed in as props. Studio feeds them its Log reading; a landing page feeds them the mock. The data
// itself, with no React in it, is its own package, `@vinaya/statistics`.

// The screens are public; the parts they are made of stay inside this folder.
export { StatisticsAnswerCard } from './answer-card'
export { StatisticsAnswerPage, StatisticsAnswerTable } from './answer-page'
export { StatisticsBoard } from './board'
export { StatisticsBarList, StatisticsCountStrip } from './parts'
export { StatisticsQuestionList } from './question-list'
