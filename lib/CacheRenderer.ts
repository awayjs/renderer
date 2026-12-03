import {
	AssetEvent,
	IAssetClass,
	Matrix3D,
	PerspectiveProjection,
	Rectangle,
} from '@awayjs/core';
import {
	AttributesBuffer,
	Image2D,
	ContextGLTriangleFace,
	ContextGLClearMask,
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

	/**
	 * When true, each filtered cache draws a magenta outline of its padded
	 * bounds and a cyan outline of its unpadded content bounds onto the cache.
	 * Off by default; set from the console or a harness before the first render.
	 */
	public static debugPad: boolean = false;

	private _texture: ImageTexture2D;
	private _textures: ITexture[] = [];
	private _parentNode: ContainerNode;
	private _onTextureInvalidate: (event: AssetEvent) => void;
	private _onInvalidateColorTransformDelegate: (event: ContainerNodeEvent) => void;
	private _onInvalidateMatrix3DDelegate: (event: ContainerNodeEvent) => void;
	private _onInvalidatePositionDelegate: (event: ContainerNodeEvent) => void;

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
		this._onInvalidateColorTransformDelegate = (_event: ContainerNodeEvent) => this.onInvalidateColorTransform();
		this._onInvalidateMatrix3DDelegate = (_event: ContainerNodeEvent) => this.onInvalidateMatrix3D();
		this._onInvalidatePositionDelegate = (_event: ContainerNodeEvent) => this.onInvalidatePosition();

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

		this._parentNode = (<ContainerNode> this.node).parent;

		this._parentNode.addEventListener(ContainerNodeEvent.INVALIDATE_COLOR_TRANSFORM, this._onInvalidateColorTransformDelegate);
		this._parentNode.addEventListener(ContainerNodeEvent.INVALIDATE_MATRIX3D, this._onInvalidateMatrix3DDelegate);
		this._parentNode.addEventListener(ContainerNodeEvent.INVALIDATE_POSITION, this._onInvalidatePositionDelegate);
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
			return super.executeRender(enableDepthAndStencil, surfaceSelector, mipmapSelector);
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
			if (CacheRenderer.debugPad && !useNonNativeBlend)
				this._drawPadDebug(targetImage);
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
	}

	private _drawPadDebug(target: Image2D): void {
		const stage = this.stage;
		const pad = this._paddedBounds;
		const bounds = this.getBounds();
		const tw = target.width;
		const th = target.height;
		const rect = new Rectangle();
		const edge = 2;

		const fill = (x: number, y: number, w: number, h: number, r: number, g: number, b: number): void => {
			if (w <= 0 || h <= 0)
				return;
			rect.setTo(x, y, w, h);
			stage.setScissor(rect);
			stage.clear(r, g, b, 1, 1, 0, ContextGLClearMask.COLOR);
		};

		const frame = (x: number, y: number, w: number, h: number, r: number, g: number, b: number): void => {
			fill(x, y, w, edge, r, g, b);
			fill(x, y + h - edge, w, edge, r, g, b);
			fill(x, y, edge, h, r, g, b);
			fill(x + w - edge, y, edge, h, r, g, b);
		};

		stage.setRenderTarget(target, false, 0, 0, true);
		// Magenta: the padded cache rect, which is the texture itself.
		frame(0, 0, tw, th, 1, 0, 1);

		// Cyan: unpadded content bounds, in texture space.
		let x = (bounds.x - pad.x) | 0;
		let y = (bounds.y - pad.y) | 0;
		let w = bounds.width | 0;
		let h = bounds.height | 0;
		if (x < 0) {
			w += x;
			x = 0;
		}
		if (y < 0) {
			h += y;
			y = 0;
		}
		if (x + w > tw)
			w = tw - x;
		if (y + h > th)
			h = th - y;
		frame(x, y, w, h, 0, 1, 1);
		stage.setScissor(null);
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
		const node = <ContainerNode> this._asset;
		const prop = node.invalidatingProperty;

		// A move only refreshes the pad, and recaches if that changes the
		// clipped pad (see RendererBase.getTraverser). A bitmap mask cannot
		// be positionally cached, and neither can the parent cache it blends into.
		// Local-tree IHP is driven only by ContainerNodeEvents on the outer node.
		// Recache when an own mask is not a descendant: that mask is baked
		// into this image and does not move with the cache. A sibling mask
		// in the parent is treated as contained, unless IHP recorded that
		// this cache moved relative to it. Inherited ancestor masks stay
		// on the quad; inside masks follow the local tree.
		if (prop === HierarchicalProperty.SCENE_POSITION
			&& !this.isBitmapMask
			&& !this.isBitmapParent
			&& !node.hasIndependentOwnMask
			&& !node.recacheSiblingMask) {
			this._boundsDirty = true;
			return;
		}

		super.onInvalidate();

		for (const key in this._renderObjects)
			this._renderObjects[key]._onInvalidateElements();

		for (const key in this._renderObjects)
			this._renderObjects[key]._onInvalidateStyle();

		this.invalidate();
		this.invalidatePasses();
	}

	public onInvalidateColorTransform(): void {
		(<ContainerNode> this._asset).invalidateHierarchicalProperty(HierarchicalProperty.COLOR_TRANSFORM);
	}

	public onInvalidateMatrix3D(): void {
		(<ContainerNode> this._asset).invalidateHierarchicalProperty(HierarchicalProperty.SCENE_TRANSFORM);
	}

	public onInvalidatePosition(): void {
		(<ContainerNode> this._asset).invalidateHierarchicalProperty(HierarchicalProperty.SCENE_POSITION);
	}

	public onClear(): void {
		this._parentNode.removeEventListener(ContainerNodeEvent.INVALIDATE_COLOR_TRANSFORM, this._onInvalidateColorTransformDelegate);
		this._parentNode.removeEventListener(ContainerNodeEvent.INVALIDATE_MATRIX3D, this._onInvalidateMatrix3DDelegate);
		this._parentNode.removeEventListener(ContainerNodeEvent.INVALIDATE_POSITION, this._onInvalidatePositionDelegate);
		this._parentNode = undefined;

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