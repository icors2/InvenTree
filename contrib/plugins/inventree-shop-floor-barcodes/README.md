# inventree-shop-floor-barcodes

Barcode plugin for shop-floor cycle counts: part IPN placards and MO/SO order line references.

On **icors2/InvenTree**, the same plugin ships as a builtin module under
`src/backend/InvenTree/plugin/builtin/barcodes/shop_floor_barcode.py` and loads
when plugin support is enabled.

## Pip install (self-hosted / non-fork tree)

```bash
pip install "git+https://github.com/icors2/InvenTree.git#subdirectory=contrib/plugins/inventree-shop-floor-barcodes"
```

Restart the web server and worker after install. Enable **Shop Floor Placard Barcodes**
in **Admin → Plugins** if it is not active.

## Configuration

In plugin settings, set **Order reference regex** (default matches patterns like
`FAB0018526-003-0102`).
