# GitHub Pages 配置

仓库根目录包含可直接运行的静态网站。GitHub 仓库 Settings → Pages → Build and deployment：选择 Deploy from a branch，分支 main，目录 / (root)，保存。根目录 `.nojekyll` 保留，以便压缩数据和字体按原路径发布。

该仓库独立于个人学术主页，不修改个人主页 Research 栏目。网页名称可以与保留的仓库路径不同。

更新时同时提交应用代码、data/manifest.json、processing-report.json 和相应的数据文件，避免清单与分块不一致。原始研究数据库与原始几何不上传。
