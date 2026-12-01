'use strict';

// Named colours used by "Name by colour". Nearest match is found in CIELAB space.
window.COLOR_NAMES = [
  ['White', 255, 255, 255], ['Snow', 250, 250, 247], ['Ivory', 255, 255, 240], ['Cream', 255, 242, 204],
  ['Off-White', 240, 238, 230], ['Linen', 233, 225, 210], ['Beige', 220, 205, 180], ['Sand', 210, 190, 160],
  ['Taupe', 160, 140, 120], ['Khaki', 189, 177, 140], ['Tan', 196, 160, 120], ['Camel', 193, 154, 107],
  ['Caramel', 175, 110, 60], ['Honey', 190, 135, 70], ['Light Oak', 200, 165, 120], ['Oak', 160, 120, 80],
  ['Walnut', 95, 65, 45], ['Dark Walnut', 70, 45, 32], ['Chocolate', 90, 55, 35], ['Coffee', 110, 80, 60],
  ['Mocha', 130, 100, 80], ['Truffle', 105, 92, 82], ['Espresso', 55, 40, 32], ['Mahogany', 110, 40, 30],
  ['Rust', 160, 70, 40], ['Terracotta', 200, 100, 70], ['Burnt Orange', 200, 85, 40], ['Orange', 240, 130, 40],
  ['Peach', 250, 200, 160], ['Coral', 240, 128, 100], ['Salmon', 240, 150, 130], ['Blush', 230, 190, 185],
  ['Pink', 240, 170, 190], ['Rose', 200, 90, 110], ['Raspberry', 180, 40, 80], ['Red', 200, 30, 35],
  ['Crimson', 160, 20, 40], ['Burgundy', 110, 20, 40], ['Wine', 90, 30, 45], ['Plum', 110, 60, 100],
  ['Purple', 110, 50, 150], ['Lavender', 190, 170, 220], ['Lilac', 200, 160, 200], ['Violet', 130, 80, 200],
  ['Indigo', 60, 50, 130], ['Navy', 25, 35, 80], ['Medium Blue', 0, 0, 205], ['Blue', 40, 90, 200],
  ['Royal Blue', 60, 90, 210], ['Sky Blue', 135, 195, 235], ['Powder Blue', 180, 210, 225], ['Steel Blue', 70, 120, 170],
  ['Denim', 80, 110, 150], ['Slate Blue', 100, 120, 140], ['Teal', 20, 120, 120], ['Turquoise', 60, 200, 190],
  ['Pale Cyan', 204, 255, 255], ['Aqua', 120, 220, 220], ['Mint', 170, 230, 200], ['Sage Green', 143, 188, 143],
  ['Olive Green', 90, 100, 50], ['Moss Green', 95, 115, 60], ['Grass Green', 85, 140, 60], ['Forest Green', 35, 85, 45],
  ['Emerald', 30, 140, 90], ['Green', 40, 160, 70], ['Lime', 170, 210, 60], ['Pistachio', 190, 210, 150],
  ['Goldenrod', 218, 165, 32], ['Mustard', 200, 160, 40], ['Gold', 212, 175, 55], ['Yellow', 245, 215, 50],
  ['Lemon', 250, 240, 140], ['Silver', 192, 192, 192], ['Light Grey', 226, 226, 226], ['Silver Grey', 198, 198, 198],
  ['Ash Grey', 170, 170, 170], ['Medium Grey', 142, 142, 142], ['Warm Grey', 165, 155, 145], ['Cool Grey', 140, 150, 160],
  ['Dim Grey', 114, 114, 114], ['Dark Grey', 86, 86, 86], ['Graphite', 63, 63, 63], ['Charcoal', 54, 54, 54],
  ['Off Black', 30, 30, 30], ['Black', 0, 0, 0],
];
