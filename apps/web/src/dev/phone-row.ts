// На телефоне ряд кнопок или отборов — одна строка с прокруткой вбок, как полоса
// экранов раздела (DevNavTabs): перенос в три-четыре строки съедал доску (GitLab
// #402). Отступы — чтобы прокрутка не срезала рамку фокуса у крайних кнопок.
// shrink-0 обязателен: у прокручиваемого ряда нет наименьшей высоты, и на низком
// экране доска сплющивала бы его до полоски.
export const PHONE_ROW = 'max-md:-mx-1 max-md:shrink-0 max-md:flex-nowrap max-md:overflow-x-auto max-md:p-1 max-md:[&>*]:shrink-0 max-md:[scrollbar-width:none] max-md:[&::-webkit-scrollbar]:hidden';
