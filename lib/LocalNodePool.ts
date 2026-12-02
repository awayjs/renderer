import { AbstractionSet, IAbstraction, IAsset, UUID } from '@awayjs/core';
import { ContainerNode, IContainer } from '@awayjs/view';

/**
 * CacheRenderer-owned pool for a cache's local ContainerNode tree.
 *
 * The pool root is stashed before init so child init (which may need
 * `.root` while attaching existing children) does not create a second
 * root. AbstractionSet only records a node after getNewAbstraction
 * returns, so the set is overridden to serve and clear that root.
 */
export class LocalNodePool {
	public readonly id: number = UUID.Next();
	public readonly abstractions: AbstractionSet;
	public rootNode: ContainerNode;

	private static _store: IAbstraction[] = [];

	constructor() {
		this.abstractions = new LocalAbstractionSet(this);
	}

	public requestAbstraction(_asset: IAsset): IAbstraction {
		return LocalNodePool._store.length ? LocalNodePool._store.pop() : new ContainerNode();
	}

	public storeAbstraction(abstraction: IAbstraction, _assetType?: string): void {
		if (abstraction === this.rootNode)
			this.rootNode = null;
		LocalNodePool._store.push(abstraction);
	}

	/**
	 * The pool is the sole owner of local-node teardown. A node's onClear
	 * does not walk children, and a display object's clear() only reaches
	 * the nodes registered on that object. Snapshot first because onClear
	 * mutates the set. Unregister before onClear so a dying mask cannot
	 * IHP a same-pool owner that is already cleared (or about to be).
	 */
	public clear(): void {
		const nodes: ContainerNode[] = [];
		if (this.rootNode)
			nodes.push(this.rootNode);
		this.abstractions.forEach((entry: IAsset) => {
			const node = <ContainerNode> <unknown> entry;
			if (node !== this.rootNode)
				nodes.push(node);
		});
		for (let i = 0; i < nodes.length; i++) {
			const container = nodes[i].container;
			if (container)
				delete container._containerNodes[this.id];
		}
		for (let i = 0; i < nodes.length; i++)
			nodes[i].onClear();
	}

	public getNode(container: IContainer): ContainerNode {
		// ContainerNode.init uses root.getNode(root). The pool is that
		// root argument; the stashed pool root is already this node.
		if (<unknown> container === this || (this.rootNode && this.rootNode.container === container))
			return this.rootNode;

		return this.abstractions.getAbstraction<ContainerNode>(container);
	}
}

class LocalAbstractionSet extends AbstractionSet {
	constructor(private readonly _localPool: LocalNodePool) {
		super(_localPool);
	}

	public getAbstraction<T extends IAbstraction>(asset: IAsset): T {
		if (this._localPool.rootNode && asset === this._localPool.rootNode.container)
			return <T> <unknown> this._localPool.rootNode;

		return super.getAbstraction(asset);
	}

	public clearAbstraction(id: number, assetType: string): void {
		const pool = this._localPool;
		if (pool.rootNode && pool.rootNode.container.id === id) {
			pool.storeAbstraction(pool.rootNode);
			return;
		}

		super.clearAbstraction(id, assetType);
	}
}
