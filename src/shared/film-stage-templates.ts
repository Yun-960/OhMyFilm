import { FILM_STAGE_MAX_OBJECTS, type FilmStage, type StageCameraPose, type StageObject, type StagePoint } from "./film-stage.js";
import type { StageLibraryAsset } from "./film-stage-library.js";

type Title = { en: string; zh: string };
type Vector = [number, number, number];
export type StageTemplateCategory = "modern" | "period" | "exterior";
export type StageTemplateEra = "ancient" | "republican" | "vintage" | "contemporary";
export interface StageTemplateTags {
  era: StageTemplateEra;
  space: "interior" | "exterior";
  architecture?: readonly Title[];
  features?: readonly Title[];
  suitableFor?: readonly Title[];
  /** A similar layout or use, without claiming the set depicts this place. */
  adaptableFor?: readonly Title[];
}

type PlacedObject = Omit<StageObject, "id" | "name" | "path"> & { name?: Title; assetId?: string };
export interface StageTemplate {
  id: string;
  category: StageTemplateCategory;
  title: Title;
  description: Title;
  hero: string;
  componentModel?: { id: string; nodeNames: string[] };
  overview: StageCameraPose;
  objects: PlacedObject[];
  tags: StageTemplateTags;
}

type StageTemplateLayout = Omit<StageTemplate, "tags">;
const point = ([x, y, z]: Vector): StagePoint => ({ x, y, z });
const title = (en: string, zh: string): Title => ({ en, zh });
const overview = (position: Vector, target: Vector, focalLength = 21): StageCameraPose => ({ position: point(position), target: point(target), focalLength });
const architecture = (id: string) => `master-architecture-${id}`;
const model = (assetId: string, position: Vector = [0, 0, 0], yaw = 0): PlacedObject => ({ kind: "model", assetId,
  position: point(position), yaw, scale: 1, scaleMode: "native", color: "#b9c3d1" });
const actor = (en: string, zh: string, position: Vector, yaw = 0, scale = 1): PlacedObject => ({ kind: "person", name: title(en, zh),
  position: point(position), yaw, scale, color: "#84a8d3" });
const surface = (name: Title, position: Vector, size: Vector, color: string): PlacedObject => ({ kind: "block", name, position: point(position),
  size: point(size), yaw: 0, scale: 1, color });

function openRoom(width: number, depth: number, height: number): PlacedObject[] {
  return [
    surface(title("Floor", "地面"), [0, 0, 0], [width, 0.05, depth], "#bfb4a2"),
    surface(title("Back wall", "后墙"), [0, 0, -depth / 2], [width, height, 0.16], "#d7d2c7"),
    surface(title("Left wall", "左墙"), [-width / 2, 0, 0], [0.16, height, depth], "#d7d2c7"),
    surface(title("Right wall", "右墙"), [width / 2, 0, 0], [0.16, height, depth], "#d7d2c7"),
  ];
}

function builtSet(id: string, category: StageTemplateCategory, name: Title, description: Title, sourceId: string, view: StageCameraPose, actors: PlacedObject[] = []): StageTemplateLayout {
  const hero = architecture(sourceId);
  return { id, category, title: name, description, hero, overview: view, objects: [model(hero), ...actors] };
}

// Layouts adapted from the upstream MIT setTemplates recipes, using the source GLB as the fallback.
const templates: StageTemplateLayout[] = [
  {
    id: "classroom", category: "modern", title: title("Classroom", "教室"), hero: architecture("2897"),
    description: title("Three-sided set with a blackboard, lectern and 12 separate desks and chairs.", "三壁敞顶，黑板、讲台与 12 套桌椅可逐个调整。"),
    overview: overview([0, 10, 12], [0, 0, -1]),
    objects: [...openRoom(12, 9, 3.2), model("master-object-2597", [0, 0.05, -3.95], 180), model("master-object-1056", [0, 0.05, -2.6], 180),
      ...[0, 1, 2].flatMap((row) => [-3.45, -1.55, 1.55, 3.45].flatMap((x) => {
        const z = -0.75 + row * 1.9;
        return [model("object-design-0240", [x, 0.05, z]), model("object-design-0000", [x, 0.05, z + 0.55])];
      })), actor("Teacher", "老师", [1, 0.05, -2.8]), actor("Student", "学生", [-2.45, 0.05, 3.25], 180)],
  },
  builtSet("modern-classroom", "modern", title("Modern classroom", "现代教室"), title("Original furnished three-wall model with whiteboard, windows and rows of desks.", "原版三壁内景，含电子白板、窗户和成排课桌椅。"),
    "2897", overview([1, 6.5, 10], [0, 0.75, -0.8]), [actor("Teacher", "老师", [0.2, 0.1, -2.7]), actor("Student", "学生", [1.5, 0.1, 2.8], 180)]),
  {
    id: "ward", category: "modern", title: title("Hospital ward", "医院病房"), hero: architecture("2895"),
    description: title("A complete ward with two rows of editable beds, IV stands and medical staff.", "带两排可单独移动的病床、输液架和医护站位的病房。"),
    overview: overview([0, 14, 13], [0, 0, -1]),
    objects: [...openRoom(12, 18, 3), ...[-1, 1].flatMap((side) => [-6, -2, 2, 6].flatMap((z) => [
      model("master-object-2452", [side * 4.3, 0.05, z], side * 90), model("master-object-0084", [side * 4.8, 0.05, z + 0.9]),
    ])), actor("Medical staff", "医护", [-0.65, 0.05, -2], 90), actor("Medical staff", "医护", [0.75, 0.05, -2], -90), actor("Visitor", "探视者", [0.9, 0.05, 3.8], 180)],
  },
  builtSet("modern-ward", "modern", title("Modern twin ward", "现代双人病房"), title("Original compact ward fitted with two beds and medical equipment.", "原版小型病房，含两张病床及监护设备。"),
    "2895", overview([0.1, 5.2, 7.5], [0, 0.75, -0.6]), [actor("Nurse", "护士", [0, 0.1, 0.5], 180)]),
  builtSet("hospital-corridor", "modern", title("Hospital corridor", "医院走廊"), title("Three-wall corridor with a waiting bench, trolley and actor marks.", "三壁走廊、候诊长椅、推床和可调站位。"),
    "2896", overview([0.6, 2.6, 11], [0, 1, -2]), [actor("Visitor", "家属", [-1.05, 0.1, 1.5], 35), actor("Visitor", "家属", [-0.8, 0.1, 2.3], -160), actor("Nurse", "护士", [0.25, 0.1, -2])]),
  builtSet("operating-room", "modern", title("Operating room", "医院手术室"), title("Original theatre set with operating table, lights and medical staff marks.", "原版手术内景，含手术台、无影灯和医护站位。"),
    "2856", overview([0.2, 4.7, 7.2], [0, 0.9, -0.4]), [actor("Surgeon", "医生", [-1.45, 0.1, 0.1], 90), actor("Nurse", "护士", [1.5, 0.1, 0.8], -90)]),
  {
    id: "ancient-street", category: "period", title: title("Ancient street market", "古街集市"), hero: architecture("2760"),
    description: title("A 76-metre market with distinct shopfronts, stalls, gatehouses, lanterns and extras.", "76 米集市，可单独调整铺楼、摊位、牌楼、灯笼和群演。"),
    overview: overview([18, 22, 46], [-1, 0, -4]),
    objects: [surface(title("Market paving", "街市路面"), [0, 0, 0], [12, 0.06, 76], "#988878"),
      ...[-1, 1].flatMap((side) => ["2760", "2763", "2762", "2667"].map((id, index) => model(architecture(id), [side * 11.5, 0, -25 + index * 16.5], side * 90))),
      ...[-36, 36].map((z) => model(architecture("2765"), [0, 0.06, z], z > 0 ? 180 : 0)),
      ...[-1, 1].flatMap((side) => [-19, -4, 10, 24].flatMap((z, index) => [
        model(architecture(["2677", "2678", "2679"][index % 3]!), [side * 4.7, 0.06, z], side * 90 + [0, -90, 180][index % 3]!),
        model(architecture("2766"), [side * 5.65, 0.06, z + 3.6]),
      ])), ...[-17, -9, 2, 12, 21, 27].map((z, index) => actor("Extra", "群演", [index % 2 ? 1.4 : -1.35, 0.06, z], index % 2 ? 180 : 15))],
  },
  builtSet("water-town", "exterior", title("Jiangnan water town", "江南水乡古镇"), title("Original 84-metre waterside compound with houses, stone bridge and covered landings.", "原版 84 米河岸合院布景，含民居、石拱桥、廊棚和河埠。"),
    "3152", overview([58, 48, 68], [0, 0.5, 0], 24), [actor("Extra", "群演", [6, 0.1, 0], 20), actor("Extra", "群演", [-6, 0.1, 4], 180)]),
  builtSet("hospital-campus", "exterior", title("Hospital campus", "医院院区"), title("Original exterior compound with outpatient, emergency and inpatient buildings.", "原版院区外景，含门诊、急诊、住院与医技建筑。"),
    "3154", overview([65, 59, 74], [0, 3, 0], 21)),
  builtSet("courthouse", "modern", title("Courtroom", "法庭"), title("Furnished courtroom with raised bench, gallery and roles for blocking.", "含高台审判席、旁听席和人物站位的法庭。"),
    "2902", overview([0, 7, 13], [0, 0.5, -1.2]), [actor("Judge", "法官", [0, 0.62, -3.1]), actor("Plaintiff", "原告", [-2.1, 0.1, -0.2], 150), actor("Defendant", "被告", [2.1, 0.1, -0.2], -150)]),
  builtSet("interrogation", "modern", title("Interrogation room", "审讯室"), title("Original three-wall set with interview table and one-way glass.", "原版三壁内景，含问讯桌和单向玻璃。"),
    "2854", overview([0.6, 2.4, 4.6], [0.2, 0.9, 0]), [actor("Suspect", "嫌疑人", [-1.4, 0.1, 0.2], 90), actor("Officer", "警官", [1.8, 0.1, 0.2], -90)]),
  builtSet("inn-room", "period", title("Period inn guestroom", "古装客栈客房"), title("Furnished inn interior with a bed, tea table and room for a three-person scene.", "带床榻、方桌和三人表演位置的客栈内景。"),
    "2841", overview([0.3, 2, 5.6], [0.3, 0.9, -0.5]), [actor("Guest", "客人", [0.1, 0, 0.4], 90), actor("Server", "小二", [-0.6, 0, 1.3], 140)]),
  builtSet("period-study", "period", title("Period study", "古装书房"), title("Original study interior with a scholar's desk, bookcases and guest seating.", "原版书房内景，含书案、书架和会客座位。"),
    "2842", overview([0.6, 2, 5.8], [0.3, 1, -0.4]), [actor("Visitor", "来客", [0.8, 0.1, 1.05], 180), actor("Attendant", "书童", [-1.4, 0.1, -0.7], 90)]),
  builtSet("shanghai-parlor", "period", title("Republican-era Shanghai parlor", "民国上海客厅"), title("Original historical parlor with living-room furnishings and standing marks.", "老上海原版公寓客厅，含沙发、茶几等家居及人物位置。"),
    "2849", overview([-0.4, 1.9, 5.8], [0.1, 1, -0.8]), [actor("Visitor", "访客", [1.15, 0.1, 0.5], 180), actor("Attendant", "女佣", [-1.6, 0.1, 0.3], 100)]),
  builtSet("tea-house", "period", title("Period tea house", "古装茶馆"), title("Furnished traditional tea-house interior for dialogue and crowd blocking.", "可用于对白与群演调度的古装茶馆室内布景。"),
    "2877", overview([2, 5, 8], [0, 0.8, -0.5]), [actor("Guest", "茶客", [0.4, 0.1, 1.8], 180)]),
  builtSet("academy", "period", title("Period academy", "古装书院学堂"), title("Original schoolroom with a teacher's desk and traditional study furniture.", "原版书院学堂，含先生书案及传统桌椅。"),
    "2876", overview([0, 5, 9], [0, 0.6, -0.7]), [actor("Teacher", "先生", [0.1, 0.1, -2])]),
  builtSet("period-classroom", "period", title("Period classroom", "年代教室"), title("Period classroom interior with a chalkboard and double desks.", "黑板与双人课桌组成的年代教室内景。"),
    "2887", overview([0, 6.5, 9], [0, 0.7, -0.9]), [actor("Teacher", "老师", [0.4, 0.1, -2.7])]),
  builtSet("period-cafe", "period", title("Republican-era café", "民国咖啡厅"), title("Historical café interior with bar, round tables and chairs.", "带吧台、圆桌及坐椅的民国咖啡厅。"),
    "2881", overview([0.7, 4.5, 7.4], [0, 0.75, -0.55]), [actor("Guest", "客人", [1.2, 0.1, 1.75], 180)]),
  builtSet("eighties-living-room", "period", title("1980s living room", "八十年代家庭客厅"), title("Furnished period living room with television, couch and sewing machine.", "带电视、沙发与缝纫机的原版年代家庭内景。"),
    "2888", overview([0, 4, 6.3], [0, 0.8, -0.4]), [actor("Family member", "家人", [0.2, 0.1, 1.4], 170)]),
  builtSet("executive-office", "modern", title("Executive office", "现代总裁办公室"), title("Original three-wall office with desk and full-height windows.", "原版三壁办公室，含办公桌和落地窗。"),
    "2891", overview([0.3, 5.5, 9], [0, 0.7, -1]), [actor("Visitor", "来访者", [0.5, 0.1, 1.6], 180)]),
  builtSet("conference-room", "modern", title("Conference room", "现代会议室"), title("Conference table, projection screen and existing seat placements.", "带长桌、投影幕和座椅的会议室。"),
    "2892", overview([0.3, 5.6, 9.2], [0, 0.65, -0.8]), [actor("Presenter", "发言人", [0.2, 0.1, -2.2])]),
  builtSet("hotel-room", "modern", title("Hotel room", "现代酒店客房"), title("Original hotel room interior with bed, side units and curtains.", "原版酒店客房内景，含大床、床头柜及窗帘。"),
    "2893", overview([0.2, 4.5, 7.8], [0, 0.8, -0.4]), [actor("Guest", "住客", [0.7, 0.1, 1.6], 180)]),
  builtSet("convenience-store", "modern", title("Convenience store", "现代便利店"), title("Original shelves, coolers and checkout counter with clerk and shopper marks.", "原版三壁便利店，含货架、冰柜、收银台和人物位置。"),
    "2909", overview([0.4, 5.8, 9.4], [0, 0.7, -0.7]), [actor("Clerk", "收银员", [3.55, 0.1, 1.6], -90), actor("Shopper", "顾客", [0.5, 0.1, 2.5], 25)]),
  builtSet("subway-platform", "exterior", title("Subway platform", "地铁站台"), title("Full-size island platform with both tracks and arched tunnel walls.", "全尺寸岛式地铁站台，带双侧轨道与筒拱隧道。"),
    "3032", overview([20, 13, 27], [0, 1.5, 0], 21)),
];

const timberRoom = [title("Chinese timber interior", "中式木结构"), title("Three-wall film set", "三壁内景")];
const doorsAndWindows = title("Doors and windows", "门窗");
const dialogue = title("Two-person dialogue", "双人对白");
// Era labels describe the set's style. Model details are grounded in the bundled catalog and recipe.
const templateTags: Readonly<Record<string, Partial<StageTemplateTags>>> = {
  classroom: { features: [title("Separate desks and chairs", "独立课桌椅"), title("Blackboard", "黑板")] },
  "ancient-street": {
    era: "ancient", space: "exterior", architecture: [title("Chinese timber shopfronts", "中式木构铺楼")],
    features: [title("Street stalls", "街巷摊位"), title("Gatehouses", "牌楼"), title("Lanterns", "灯笼")],
    suitableFor: [title("Market crowd blocking", "市集群演调度")],
  },
  "water-town": {
    era: "ancient", space: "exterior", architecture: [title("Jiangnan riverside houses", "江南水乡民居")],
    features: [title("Stone arch bridge", "石拱桥"), title("Covered landings", "廊棚河埠")],
  },
  "hospital-campus": { space: "exterior" },
  "inn-room": {
    era: "ancient", architecture: timberRoom,
    features: [title("Bed", "床榻"), title("Square tea table", "方桌"), title("Lattice windows", "格窗")],
    suitableFor: [dialogue],
  },
  "period-study": {
    era: "ancient", architecture: timberRoom,
    features: [title("Writing desk", "书案"), title("Bookcases", "书架"), title("Lattice windows", "格窗")],
    suitableFor: [title("Receive a guest", "会客"), dialogue],
  },
  "shanghai-parlor": {
    era: "republican", features: [title("Sofa", "沙发"), title("Round tea table", "圆茶几"), title("Gramophone", "留声机")],
    suitableFor: [title("Domestic scenes", "家庭戏"), title("Receive a guest", "会客")],
  },
  "tea-house": {
    era: "ancient", architecture: timberRoom,
    features: [doorsAndWindows, title("Wooden tea tables", "木桌"), title("Square tea tables and benches", "八仙桌与长凳"),
      title("Counter", "柜台"), title("Storyteller's platform", "说书台"), title("Lanterns", "灯笼")],
    suitableFor: [dialogue, title("Storytelling", "说书")],
    adaptableFor: [title("Main hall", "堂屋"), title("Dining table", "饭桌"), title("Dining table", "餐桌")],
  },
  academy: {
    era: "ancient", architecture: [title("Three-wall film set", "三壁内景")],
    features: [title("Lectern", "讲台"), title("Low desks", "矮课桌"), title("Cushions", "蒲团")],
  },
  "period-classroom": {
    era: "vintage", features: [title("Blackboard", "黑板"), title("Two-person desks", "双人课桌"), doorsAndWindows],
  },
  "period-cafe": {
    era: "republican", features: [title("Bar counter", "吧台"), title("Round tables", "圆桌"), title("Gramophone", "留声机")],
  },
  "eighties-living-room": {
    era: "vintage", features: [title("Television", "电视"), title("Sewing machine", "缝纫机")],
    suitableFor: [title("Domestic scenes", "家庭戏")],
  },
};

export function availableStageTemplates(assets: ReadonlyMap<string, StageLibraryAsset>): StageTemplate[] {
  const editable = new Map<string, NonNullable<StageTemplate["componentModel"]>>();
  for (const { id, sourceAssetId, componentNames } of assets.values()) {
    if (sourceAssetId && componentNames?.length) editable.set(sourceAssetId, { id, nodeNames: componentNames });
  }
  return templates.filter((template) => template.objects.length <= FILM_STAGE_MAX_OBJECTS &&
    template.objects.every(({ assetId }) => !assetId || assets.has(assetId))).map((template) => {
      const componentModel = editable.get(template.hero);
      const objects = componentModel ? template.objects.map((object) =>
        object.assetId === template.hero ? { ...object, assetId: componentModel.id } : object) : template.objects;
      return { ...template, objects, componentModel, tags: { era: "contemporary", space: "interior", ...templateTags[template.id] } };
    });
}

export function assembleStageTemplate(template: StageTemplate, paths: ReadonlyMap<string, string>, locale: keyof Title,
  assets: ReadonlyMap<string, StageLibraryAsset>, nextId = () => crypto.randomUUID()): FilmStage {
  const objects = template.objects.map(({ assetId, name, ...object }): StageObject => {
    const asset = assetId ? assets.get(assetId) : undefined;
    const path = assetId ? paths.get(assetId) : undefined;
    if (object.kind === "model" && (!asset || !path)) throw new Error(`Missing stage template asset ${assetId}.`);
    return { ...structuredClone(object), id: nextId(), name: (name?.[locale] || asset?.name[locale] || template.title[locale]).slice(0, 160), ...(path ? { path } : {}) };
  });
  return { version: 1, objects, overview: structuredClone(template.overview) };
}

export function stageTemplateModelIds(template: StageTemplate): string[] {
  return [...new Set(template.objects.flatMap(({ assetId }) => assetId ? [assetId] : []))];
}
