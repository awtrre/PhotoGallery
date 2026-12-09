/** 人物改了(查看器里起名、归人、This Is Not……):Collections 页听到后重新取人物列表,People 里马上看到 */
export const PEOPLE_CHANGED = 'people-changed'
export const notifyPeopleChanged = () => window.dispatchEvent(new Event(PEOPLE_CHANGED))
