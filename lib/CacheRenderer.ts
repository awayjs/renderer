import {
	AssetEvent,
	IAssetClass,
	Matrix3D,
	PerspectiveProjection,
} from '@awayjs/core';
import {
	AttributesBuffer,
	Image2D,
	ContextGLTriangleFace,
	StageEvent,
	ImageSampler
} from '@awayjs/stage';
import {
	ContainerNode,
	ContainerNodeEvent,
	HierarchicalProperty,
	INode,
	PickGroup
} from '@awayjs/view';

import { IMaterial } from './base/IMaterial';
import { ITexture } from './base/ITexture';
import { Style } from './base/Style';
import { _IRender_MaterialClass } from './base/_IRender_MaterialClass';
import { _Render_RenderableBase } from './base/_Render_RenderableBase';
import { _Render_RendererMaterial } from './base/_Render_RendererMaterial';
import { _Stage_ElementsBase } from './base/_Stage_ElementsBase';
import { TriangleElements, _Stage_TriangleElements } from './elements/TriangleElements';
import { MaterialEvent } from './events/MaterialEvent';
import { RendererBase } from './RendererBase';
import { RenderGroup, RenderPool } from './RenderGroup';
import { ImageTexture2D } from './textures/ImageTexture2D';
import { Settings as StageSettings } from '@awayjs/stage';
import { RenderEntity } from './base/RenderEntity';
import { DefaultRenderer } from './DefaultRenderer';
import { IRenderable } from './base/IRenderable';
import { IRenderContainer } from './base/IRenderContainer';

export class CacheRenderer extends RendererBase implements IMaterial, IRenderable {
	public static assetType: string = '[renderer CacheRenderer]';

	private _texture: ImageTexture2D;
	private _textures: ITexture[] = [];
	private _onTextureInvalidate: (event: AssetEvent) => void;
	private _onMaskInvalidate: (event: ContainerNodeEvent) => void;
	private _maskNodes: ContainerNode[] = [];
	private _maskContentInvalidate: boolean = false;
	private _maskResolveQueued: boolean = false;
	private _maskRelative: number[] = [];
	private _cacheWorld: number[] = [];
	private _cacheLocal: number[] = [];
	private _maskRelTmp: Matrix3D = new Matrix3D();
	private static _pendingMaskRecache: CacheRenderer[] = [];

	public animateUVs: boolean = false;

	public bothSides: boolean = false;

	public curves: boolean = false;

	public imageRect: boolean = false;

	public useColorTransform: boolean = true;

	public alphaBlending: boolean = true;

	public alphaThreshold: number = 0;

	public get assetType(): string {
		return CacheRenderer.assetType;
	}

	/**
	* The 2d texture to use as a bitmap cache.
	*/
	public get texture(): ImageTexture2D {

		//TODO check invalidation of _texture

		return this._texture;
	}

	public set texture(value: ImageTexture2D) {
		if (this._texture == value)
			return;

		if (this._texture)
			this.removeTexture(this._texture);

		this._texture = value;

		if (this._texture)
			this.addTexture(this._texture);

		this.invalidatePasses();
	}

	constructor() {
		super();

		this._onTextureInvalidate = (event: AssetEvent) => this.invalidate();
		this._onMaskInvalidate = (event: ContainerNodeEvent) => {
			if ((<ContainerNode> event.target).invalidatingProperty !== HierarchicalProperty.SCENE_POSITION)
				this._maskContentInvalidate = true;
			this._queueMaskResolve();
		};

		this._traverserGroup = RenderGroup.getInstance(CacheRenderer);
		this._maskGroup = RenderGroup.getInstance(DefaultRenderer);
	}

	public _onInvalidateElements(): void {
		// for (const key in this._abstractionPool)
		// 	(this._abstractionPool[key] as _Render_RenderableBase)._onInvalidateElements();
	}

	public _onInvalidateMaterial(): void {
		// for (const key in this._abstractionPool)
		// 	(this._abstractionPool[key] as _Render_RenderableBase)._onInvalidateMaterial();
	}

	public init(node: INode, pool: RenderPool): void {
		super.init(node, pool);

		pool.view.stage.addEventListener(StageEvent.INVALIDATE_SIZE, this._onSizeInvalidateDelegate);

		// for check filters/blends changes
		(<IRenderContainer> node.container)._renderObjects[pool.id] = this;

		this.texture = new ImageTexture2D();

		this._updateMaskListeners();
	}

	public render(
		enableDepthAndStencil: boolean = true,
		surfaceSelector: number = 0,
		mipmapSelector: number = 0,
		maskConfig: number = 0
	): void {
		// the traversal culls against the projection of the pad known so far
		const target = <Image2D> this.view.target;

		if (target)
			this._initRender(target);

		super.render(enableDepthAndStencil, surfaceSelector, mipmapSelector, maskConfig);
	}

	public executeRender(
		enableDepthAndStencil: boolean = true,
		surfaceSelector: number = 0,
		mipmapSelector: number = 0
	): void {
		const container = this.node.container;

		const stage = this.stage;
		const useNonNativeBlend = this.useNonNativeBlend;

		// descendant caches attach while this renderer traverses, which can
		// grow its pad: size the image and set up the render only now
		const scale = this.getBoundsScale();
		const targetImage = <Image2D> (useNonNativeBlend ? this.parent.style.image : this._style.image);

		if (!targetImage) {
			super.executeRender(enableDepthAndStencil, surfaceSelector, mipmapSelector);
			return;
		}

		// WE MUST store older render target config,
		// because node can have cached child, that can be filtered
		this.stage.pushRenderTargetConfig();

		const msaa = stage.context.glVersion === 2 && StageSettings.ENABLE_MULTISAMPLE_TEXTURE;

		// we not require use TMP texture when not have MSAA
		const sourceImage: Image2D = (msaa)
			? stage.filterManager.popTemp(targetImage.width, targetImage.height, true)
			: targetImage;

		//for DefaultRenderer when child has a blendmode applied
		if (useNonNativeBlend) {
			const proj = this.parent.view.projection;
			this.parent.view.projection = new PerspectiveProjection();
			this.parent.view.target = targetImage;
			//this.parent.disableClear = true;
			this.parent._initRender(targetImage);
			this.parent.executeRender();
			this.parent.resetHead();
			//this.parent.disableClear = false;
			this.parent.view.target = null;
			this.parent.view.projection = proj;
			this._disableClear = true;
		}

		this._initRender(sourceImage);
		super.executeRender(enableDepthAndStencil, surfaceSelector, mipmapSelector);

		if (targetImage.width * targetImage.height === 0) {
			throw new Error('Cannot have image with size 0 * 0');
		}

		//@ts-ignore
		const filters = container.filters;
		if (filters && filters.length > 0) {
			filters.forEach((e) => e && (e.imageScale = scale));
			stage.filterManager.applyFilters(
				sourceImage,
				targetImage, // because we use source as filter target - we not require copy
				targetImage.rect,
				targetImage.rect,
				filters
			);
		} else if (msaa) {
			// this is fast, it should only call blitFramebuffer,
			// same as in regular MSAA
			stage.filterManager.copyPixels(
				sourceImage,
				targetImage,
				targetImage.rect,
				targetImage.rect.topLeft,
				useNonNativeBlend,
				useNonNativeBlend ? <string> container.blendMode : ''
			);
		}

		if (msaa) {
			stage.filterManager.pushTemp(sourceImage);
		}

		// pop render target after any filters,
		// required for deep filters (when node with filter has filtered child)
		this.stage.popRenderTarget();

		this._storeMaskRelatives();
	}

	public _updateBounds(): void {
		super._updateBounds();

		const image =  <Image2D> this._style.image;
		const pad = this._paddedBounds;

		if (image) {
			// no-op when the size is unchanged, so a pad-only refresh does not
			// dispose the texture
			image._setSize(pad.width, pad.height);
		} else {

			this._style.image = new Image2D(pad.width, pad.height, false);
			this._style.sampler = new ImageSampler(false, false, false);
			//this._view.target = this._style.image;
		}
	}

	// apply blend modes and swap texture if needed
	public preActivateRenderPass() {

	}

	public getNumTextures(): number {
		return this._textures.length;
	}

	public getTextureAt(index: number): ITexture {
		return this._textures[index];
	}

	public addTexture(texture: ITexture): void {
		this._textures.push(texture);

		texture.addEventListener(AssetEvent.INVALIDATE, this._onTextureInvalidate);

		this.invalidate();
	}

	public removeTexture(texture: ITexture): void {
		this._textures.splice(this._textures.indexOf(texture), 1);

		texture.removeEventListener(AssetEvent.INVALIDATE, this._onTextureInvalidate);

		this.invalidate();
	}

	/**
	 * Marks the shader programs for all passes as invalid, so they will be recompiled before the next use.
	 *
	 * @private
	 */
	public invalidatePasses(): void {
		this.dispatchEvent(new MaterialEvent(MaterialEvent.INVALIDATE_PASSES, this));
	}

	/**
	 *
	 */
	public enterNode(node: ContainerNode): boolean {
		const enter: boolean = super.enterNode(node);

		if (enter && node.boundsVisible)
			this.applyEntity(node.getBoundsPrimitive(PickGroup.getPool(this.rootView)));

		return enter;
	}

	public onInvalidate(): void {
		// A move only refreshes the pad, and recaches if that changes the
		// clipped pad (see RendererBase.getTraverser). A bitmap mask's image
		// depends on where it sits in the owner's pad, so it always recaches.
		// Whether a masked cache recaches on a move is decided later from
		// the mask-invalidate record (see resolveMaskRecache).
		if (!this.isBitmapMask && (<ContainerNode> this._asset).invalidatingProperty
			=== HierarchicalProperty.SCENE_POSITION) {
			this._boundsDirty = true;
			this._queueMaskResolve();
			return;
		}

		this._updateMaskListeners();

		super.onInvalidate();

		for (const key in this._renderObjects)
			this._renderObjects[key]._onInvalidateElements();

		for (const key in this._renderObjects)
			this._renderObjects[key]._onInvalidateStyle();

		this.invalidate();
		this.invalidatePasses();
	}

	public onInvalidateSceneTransform(): void {
		(<ContainerNode> this._asset).invalidateHierarchicalProperty(HierarchicalProperty.SCENE_TRANSFORM);
		this.onInvalidate();
	}

	public onInvalidateColorTransform(): void {
		(<ContainerNode> this._asset).invalidateHierarchicalProperty(HierarchicalProperty.COLOR_TRANSFORM);
		this.invalidate();
	}


	/**
	 * Decide a deferred recache from the mask-invalidate record.
	 * Order inside one propagation is not fixed, so this runs at the next
	 * root render (and again at getTraverser if still pending) rather than
	 * at event time. Flushing at the root is required so a descendant cache
	 * can recache even when a parent cache would otherwise skip its subtree.
	 *
	 * For a pending record on a masked cache, recache when the mask
	 * content changed, or when a mask's transform relative to the cache
	 * has changed since the image was last drawn. A move of the cache
	 * itself, or of a parent cache that contains this one, leaves those
	 * relatives unchanged and is skipped. A scene-composited cache whose
	 * ancestors moved still recaches: a baked clip is snapped in root
	 * space, and that snap can change even when the relatives do not.
	 */
	public resolveMaskRecache(): void {
		this._maskResolveQueued = false;

		const recache = this._maskContentInvalidate
			|| (this._maskNodes.length > 0
				&& (this._maskRelativesChanged() || this._cacheSnapChanged()));

		this._maskContentInvalidate = false;

		if (recache)
			this.onInvalidate();
	}


	private _maskRelativeMatrix(mask: ContainerNode, dest: Matrix3D): void {
		dest.copyFrom(mask.getMatrix3D());
		dest.append((<ContainerNode> this._asset).getInverseMatrix3D());
	}

	private _copyRaw(src: Float32Array, dest: number[]): void {
		dest.length = 16;
		for (let j = 0; j < 16; j++)
			dest[j] = src[j];
	}

	private _rawEquals(raw: Float32Array, stored: number[]): boolean {
		if (stored.length !== 16)
			return false;
		for (let j = 0; j < 16; j++) {
			if (raw[j] !== stored[j])
				return false;
		}
		return true;
	}

	private _storeMaskRelatives(): void {
		const n = this._maskNodes.length;
		this._maskRelative.length = n * 16;
		const tmp = this._maskRelTmp;
		for (let i = 0; i < n; i++) {
			this._maskRelativeMatrix(this._maskNodes[i], tmp);
			const raw = tmp._rawData;
			const off = i * 16;
			for (let j = 0; j < 16; j++)
				this._maskRelative[off + j] = raw[j];
		}
		const node = <ContainerNode> this._asset;
		this._copyRaw(node.getMatrix3D()._rawData, this._cacheWorld);
		this._copyRaw(node.container.transform.matrix3D._rawData, this._cacheLocal);
	}

	private _cacheSnapChanged(): boolean {
		if (this.parent instanceof CacheRenderer)
			return false;
		const node = <ContainerNode> this._asset;
		return !this._rawEquals(node.getMatrix3D()._rawData, this._cacheWorld)
			&& this._rawEquals(node.container.transform.matrix3D._rawData, this._cacheLocal);
	}

	private _maskRelativesChanged(): boolean {
		const n = this._maskNodes.length;
		if (this._maskRelative.length !== n * 16)
			return true;
		const tmp = this._maskRelTmp;
		for (let i = 0; i < n; i++) {
			this._maskRelativeMatrix(this._maskNodes[i], tmp);
			const raw = tmp._rawData;
			const off = i * 16;
			for (let j = 0; j < 16; j++) {
				if (raw[j] !== this._maskRelative[off + j])
					return true;
			}
		}
		return false;
	}

	public static flushMaskRecache(): void {
		const list = CacheRenderer._pendingMaskRecache;
		if (!list.length)
			return;
		CacheRenderer._pendingMaskRecache = [];
		for (let i = 0; i < list.length; i++) {
			const cache = list[i];
			if (cache._asset)
				cache.resolveMaskRecache();
			else
				cache._maskResolveQueued = false;
		}
	}

	private _queueMaskResolve(): void {
		if (this._maskResolveQueued)
			return;
		this._maskResolveQueued = true;
		CacheRenderer._pendingMaskRecache.push(this);
	}

	private _updateMaskListeners(): void {
		const node = <ContainerNode> this._asset;
		const owners = node.getMaskOwners();
		const next: ContainerNode[] = [];

		if (owners) {
			for (let i = 0; i < owners.length; i++) {
				const owner = owners[i];
				const list = owner.getMasks(true);
				for (let j = 0; j < list.length; j++) {
					if (next.indexOf(list[j]) === -1)
						next.push(list[j]);
				}
			}
		}

		// getMasks() omits a script mask once it is applied as a bitmap
		// mask, and getMaskOwners() then does not list that owner. Pick
		// the bitmap mask up here so recache can listen to it without
		// the stencil path treating the owner as a geometry source.
		for (let n: ContainerNode = node; n; n = n.parent) {
			const bitmap = n.bitmapMaskNode;
			if (bitmap && next.indexOf(bitmap) === -1)
				next.push(bitmap);
			if (n.getMaskId() != -1)
				break;
		}

		const prev = this._maskNodes;
		if (prev.length === next.length) {
			let same = true;
			for (let i = 0; i < next.length; i++) {
				if (prev[i] !== next[i]) {
					same = false;
					break;
				}
			}
			if (same)
				return;
		}

		for (let i = 0; i < prev.length; i++)
			prev[i].removeEventListener(ContainerNodeEvent.MASKS_INVALIDATE, this._onMaskInvalidate);

		for (let i = 0; i < next.length; i++)
			next[i].addEventListener(ContainerNodeEvent.MASKS_INVALIDATE, this._onMaskInvalidate);

		this._maskNodes = next;
		this._maskRelative.length = 0;
		this._cacheWorld.length = 0;
		this._cacheLocal.length = 0;
	}

	public onClear(): void {
		const prev = this._maskNodes;
		for (let i = 0; i < prev.length; i++)
			prev[i].removeEventListener(ContainerNodeEvent.MASKS_INVALIDATE, this._onMaskInvalidate);
		this._maskNodes = [];
		this._maskContentInvalidate = false;
		this._maskResolveQueued = false;
		this._maskRelative.length = 0;
		this._cacheWorld.length = 0;
		this._cacheLocal.length = 0;


		this.removeTexture(this._texture);
		this._texture.clear();
		this._texture = null;
		this._style.image.clear();
		this._style.image = null;

		this.view.stage.removeEventListener(StageEvent.INVALIDATE_SIZE, this._onSizeInvalidateDelegate);

		const container: IRenderContainer = <IRenderContainer> (<ContainerNode> this._asset).container;

		if (container)
			delete container._renderObjects[this.pool.id];

		super.onClear();
	}

	public static registerMaterial(renderMaterialClass: _IRender_MaterialClass, materialClass: IAssetClass): void {
		RenderGroup.getInstance(CacheRenderer).registerMaterial(renderMaterialClass, materialClass);
	}
}

export class _Render_Renderer extends _Render_RenderableBase {

	public static assetType: string = '[render Renderer]';

	private _elements: TriangleElements;

	protected _getStageElements(): _Stage_ElementsBase {

		const asset = <CacheRenderer> this.renderable;
		const paddedBounds = asset.getPaddedBounds();
		const matrix3D: Matrix3D = Matrix3D.CALCULATION_MATRIX;
		const scale: number = asset.getBoundsScale();

		matrix3D.copyFrom(this.entity.renderSceneTransform);
		matrix3D.appendScale(scale, scale, scale);
		matrix3D.invert();

		const vectors: number[] = [
			paddedBounds.left, paddedBounds.top, 0,
			paddedBounds.right, paddedBounds.bottom, 0,
			paddedBounds.right, paddedBounds.top, 0,

			paddedBounds.left, paddedBounds.top, 0,
			paddedBounds.left, paddedBounds.bottom, 0,
			paddedBounds.right, paddedBounds.bottom, 0,
		];

		matrix3D.transformVectors(vectors, vectors);

		let elements: TriangleElements = this._elements;

		if (!elements) {
			elements = this._elements = new TriangleElements(new AttributesBuffer(5, 6));
			elements.setPositions(vectors);
			elements.setUVs([0, 0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1]);
		} else {
			elements.setPositions(vectors);
		}

		return this._stage.abstractions.getAbstraction<_Stage_TriangleElements>(elements);
	}

	public draw(
		enableDepthAndStencil: boolean = true,
		surfaceSelector: number = 0, mipmapSelector: number = 0, maskConfig: number = 0): void {

		// disable cull, because for render to texture it is bugged
		this._stage.context.setCulling(ContextGLTriangleFace.NONE);
		super.draw();
	}

	protected _getRenderMaterial(): _Render_RendererMaterial {
		return this.entity.renderer
			.getRenderElements(this.stageElements.elements).abstractions
			.getAbstraction<_Render_RendererMaterial>((<CacheRenderer> this.renderable));
	}

	protected _getStyle(): Style {

		return this.renderable.style;
	}
}
DefaultRenderer.registerMaterial(_Render_RendererMaterial, CacheRenderer);
CacheRenderer.registerMaterial(_Render_RendererMaterial, CacheRenderer);
RenderEntity.registerRenderable(_Render_Renderer, CacheRenderer);