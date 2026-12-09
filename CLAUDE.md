# PhotoGallery 项目指令

## 前端:不要重复造轮子,保持一致

- 写新界面前,先找项目里已有的同类界面 / 组件,照着用、照着改;不要自己再写一套样子差不多的东西。
- 同一类东西在全站长得一样、动得一样:用词格式、图标、颜色、按下的效果、加载方式都和已有的保持一致。拿不准就去看现有页面怎么做。
- 发现两处在做同一件事,就收成一个共用组件,不要再复制一份。

### 已有的共用零件(新代码直接用)

| 要做的 | 用这个 |
|---|---|
| 加载中 | `common/Loading` 的 `LoadingCenter`(和主页瀑布流同一套:220ms 后才出现,胶囊在可视区正中);不要写 "Loading…" 文字或自己的转圈 |
| 从底部升起的页(左上玻璃叉、标题、右上按钮、可滚动内容) | `collections/shared/EditSheet` 的 `Sheet`;右上蓝勾用 `DoneButton` |
| 新建 / 编辑面板(左上叉、右上蓝勾、中间封面、按钮、名字) | `collections/shared/EditSheet`:`EditSheet`(= `Sheet` + 保存勾)、`EditCover`、`EditPill`、`NameField`、`EditError` |
| 选照片 / 选封面 | `collections/shared/PhotoPicker`(`pool` = 只在这些照片里选) |
| 三列封面网格、长按浮起(Add to Album / Add to Person) | `albums/AlbumTile` 的 `PickTile` + `AlbumContextMenu` |
| 相册 / 人物封面 | `AlbumFace`;人物封面带 `cover.crop`,由 `common/FaceCover` 用网格缩略图按人脸框裁(不要另外下载图、不要画 canvas) |
| 人脸小图 | `home/PeoplePage` 的 `FaceThumb` |
| 玻璃菜单、菜单行、确认面板、提示 | `collections/shared/Overlays`:`GlassMenu`、`MenuRow`(`danger` = 红色)、`MenuDivider`、`ConfirmSheet`、`Toast` |
| 整页从左往右滑返回 | `common/useSwipeBack` |

### 约定

- 危险操作(Archive、Delete、Remove、This Is Not xx、Hide)在所有菜单里图标和文字都是红色。
- 灰底蓝字的按钮按下没有效果;按钮从一开始就是可用的颜色,不要从灰变蓝(数据没到时点了,就等到了再执行)。
- 没加载好的图用灰色占位底,不要先放一张别的图再换掉。
- 面板里不显示 "xx photos selected" 这类数字。
